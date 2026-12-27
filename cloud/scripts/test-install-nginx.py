#!/usr/bin/env python3
"""Exercise the installer against temporary configurations, never a real server."""
import contextlib
import importlib.util
import io
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest import mock


sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location('bosstodo_install_nginx', ROOT / 'deploy' / 'install-nginx.py')
INSTALLER = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = INSTALLER
SPEC.loader.exec_module(INSTALLER)
HOST = 'ai.zhongcaowa.cn'
TEMPLATE = 'nginx-bosstodo-locations.conf'


class FakeNginx:
    def __init__(self, results=()):
        self.calls = []
        self.results = iter(results)

    def __call__(self, command, **kwargs):
        self.calls.append(command)
        result = next(self.results, 0)
        if isinstance(result, BaseException):
            raise result
        return subprocess.CompletedProcess(command, result, '', 'fixture command rejected' if result else '')


class InstallNginxTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix='bosstodo-nginx-test-')
        self.addCleanup(self.temporary.cleanup)
        self.base = Path(self.temporary.name).resolve()
        self.release = self.base / 'release'
        (self.release / 'deploy').mkdir(parents=True)
        (self.release / 'deploy' / TEMPLATE).write_bytes((ROOT / 'deploy' / TEMPLATE).read_bytes())
        self.conf = self.base / 'nginx'
        self.conf.mkdir()
        self.main = self.conf / 'nginx.conf'
        self.include = self.conf / f'bosstodo-{HOST}.locations.inc'
        self.runner = FakeNginx()
        self.block_real_commands = mock.patch.object(
            INSTALLER.subprocess, 'run', side_effect=AssertionError('Real server commands are forbidden in this test'))
        self.block_real_commands.start()
        self.addCleanup(self.block_real_commands.stop)

    def write(self, filename, text):
        filename.parent.mkdir(parents=True, exist_ok=True)
        filename.write_bytes(text.encode('utf-8'))

    def server(self, locations='', hostname=HOST):
        return ('server {\n    listen 443 ssl;\n    server_name ' + hostname + ';\n'
                '    ssl_certificate /fixture/cert.pem;\n'
                '    ssl_certificate_key /fixture/key.pem;\n' + locations + '\n}\n')

    def config(self, locations='', hostname=HOST):
        self.write(self.main, 'events {}\nhttp {\n' + self.server(locations, hostname) + '}\n')

    def install(self, **kwargs):
        return INSTALLER.install(self.release, self.conf, 'fixture-nginx', runner=self.runner, **kwargs)

    def backups(self):
        return sorted(filename for filename in (self.base / 'bosstodo-nginx-backups').rglob('*') if filename.is_file())

    def managed_locations(self):
        return {INSTALLER.location_uri(node): node for node in INSTALLER.parse(INSTALLER.read_text(self.include))}

    def assert_restricted(self):
        locations = self.managed_locations()
        for uri in ('/bosstodo/admin', '/bosstodo/admin/',
                    '/bosstodo/identity/realms/bosstodo-admin', '/bosstodo/identity/realms/bosstodo-admin/'):
            with self.subTest(uri=uri):
                node = locations[uri]
                acl = [child.values for child in node.children if child.values[0] in ('allow', 'deny')]
                self.assertEqual(acl, [('allow', '127.0.0.1'), ('allow', '::1'), ('deny', 'all')])
                self.assertIn(('satisfy', 'all'), [child.values for child in node.children])
                self.assertNotIn('return', [child.values[0] for child in node.children])
                self.assertNotIn('rewrite', [child.values[0] for child in node.children])
                self.assertEqual(node.values[1], '=' if not uri.endswith('/') else '^~')

    def test_fresh_install_has_one_include_and_restricted_entry_points(self):
        self.config('    location / { root /srv/portal; }')
        result = self.install()
        self.assertTrue(result['changed'])
        self.assertEqual(result['include'], self.include)
        config = INSTALLER.read_text(self.main)
        self.assertEqual(config.count(INSTALLER.quote_path(self.include)), 1)
        self.assertIn('location / { root /srv/portal; }', config)
        self.assert_restricted()
        self.assertEqual(len(self.managed_locations()), len(INSTALLER.ROUTES) + sum(route[4] for route in INSTALLER.ROUTES))
        self.assertEqual(self.runner.calls, [
            ['fixture-nginx', '-t', '-c', str(self.main)],
            ['fixture-nginx', '-s', 'reload', '-c', str(self.main)],
        ])
        self.assertEqual(len(self.backups()), 1)

    def test_other_servers_locations_comments_and_crlf_survive_verbatim(self):
        unrelated = ('    # quoted syntax must remain untouched: { ; }\r\n'
                     '    location /reports/ {\r\n'
                     '        add_header X-Fixture "literal }; # value";\r\n'
                     '        proxy_pass http://reports/${tenant};\r\n'
                     '    }\r\n'
                     '    location ~ "^/assets/[a-z]{2}\\.js$" { root /srv/static; }\r\n')
        http_redirect = 'server { listen 80; server_name ' + HOST + '; return 301 https://$host$request_uri; }\r\n'
        other_server = self.server('    location /bosstodo/mcp { proxy_pass http://other/mcp; }', 'other.example')
        self.write(self.main, 'events {}\r\nhttp {\r\n' + http_redirect + other_server
                   + self.server(unrelated) + '}\r\n')
        self.install()
        result = INSTALLER.read_text(self.main)
        for original in (unrelated, http_redirect, other_server):
            self.assertIn(original, result)

    def test_active_included_vhost_selected_and_inactive_files_untouched(self):
        main = 'events {}\nhttp { include vhosts/*.conf; }\n'
        self.write(self.main, main)
        vhost = self.conf / 'vhosts' / 'active.conf'
        self.write(vhost, self.server(hostname='alias.example ' + HOST))
        inactive = self.conf / 'disabled.conf'
        self.write(inactive, self.server())
        inactive_before = inactive.read_bytes()
        result = self.install()
        self.assertEqual(result['config'], vhost.resolve())
        self.assertEqual(INSTALLER.read_text(self.main), main)
        self.assertEqual(inactive.read_bytes(), inactive_before)
        self.assertIn(INSTALLER.quote_path(self.include), INSTALLER.read_text(vhost))

    def test_missing_or_ambiguous_https_server_fails_before_writing(self):
        fixtures = ['events {}\nhttp {}',
                    'events {}\nhttp { server { listen 80; server_name ' + HOST + '; } }',
                    'events {}\nhttp {' + self.server() + self.server() + '}']
        for config in fixtures:
            with self.subTest(config=config):
                self.write(self.main, config)
                with self.assertRaisesRegex(RuntimeError, 'exactly one explicit HTTPS server'):
                    self.install()
                self.assertEqual(INSTALLER.read_text(self.main), config)
                self.assertFalse(self.include.exists())
                self.assertEqual(self.backups(), [])
        self.assertEqual(self.runner.calls, [])

    def test_unrelated_route_with_owned_uri_is_not_overwritten(self):
        for uri, body in [('/bosstodo/', 'proxy_pass http://billing/account/;'),
                          ('/bosstodo/mcp', 'proxy_pass http://127.0.0.1:9999/v1/;'),
                          ('/bosstodo/admin/', 'proxy_pass http://127.0.0.1:14321/admin/; return 200 open;')]:
            with self.subTest(uri=uri):
                self.config('    location ^~ ' + uri + ' { ' + body + ' }')
                original = self.main.read_bytes()
                with self.assertRaisesRegex(RuntimeError, 'unverified ownership'):
                    self.install()
                self.assertEqual(self.main.read_bytes(), original)
                self.assertFalse(self.include.exists())
                self.assertEqual(self.backups(), [])
        self.assertEqual(self.runner.calls, [])

    def test_nested_unmanaged_location_fails_before_writing(self):
        self.config('location /bosstodo/ { proxy_pass http://127.0.0.1:14318/;'
                    ' location /bosstodo/private/ { deny all; } }')
        with self.assertRaisesRegex(RuntimeError, 'unverified ownership'):
            self.install()
        self.assertFalse(self.include.exists())

    def test_unmanaged_include_is_never_overwritten(self):
        self.config()
        original = self.main.read_bytes()
        self.write(self.include, '# operator-owned file\n')
        with self.assertRaisesRegex(RuntimeError, 'unmanaged'):
            self.install()
        self.assertEqual(self.main.read_bytes(), original)
        self.assertEqual(INSTALLER.read_text(self.include), '# operator-owned file\n')
        self.assertEqual(self.runner.calls, [])

    def test_managed_include_shared_with_other_server_is_rejected(self):
        self.config()
        self.install()
        self.write(self.main, INSTALLER.read_text(self.main).replace(
            '\n}\n}', '\n}\n' + self.server(
                'include ' + INSTALLER.quote_path(self.include) + ';', 'other.example') + '}'))
        original = self.main.read_bytes()
        calls = len(self.runner.calls)
        with self.assertRaisesRegex(RuntimeError, 'outside the target server'):
            self.install()
        self.assertEqual(self.main.read_bytes(), original)
        self.assertEqual(len(self.runner.calls), calls)

    def test_more_specific_admin_location_is_not_allowed_to_bypass_acl(self):
        for uri in ('/bosstodo/admin/health', '/bosstodo/identity/realms/bosstodo-admin/protocol/'):
            with self.subTest(uri=uri):
                self.config('location = ' + uri + ' { proxy_pass http://elsewhere; }')
                original = self.main.read_bytes()
                with self.assertRaisesRegex(RuntimeError, 'unverified ownership'):
                    self.install()
                self.assertEqual(self.main.read_bytes(), original)
                self.assertFalse(self.include.exists())
                self.assertEqual(self.runner.calls, [])

    def test_external_admin_route_is_rejected_but_other_includes_preserved(self):
        extra = self.conf / 'server-extra.inc'
        self.write(extra, 'location = /bosstodo/admin { proxy_pass http://elsewhere; }')
        self.config('include server-extra.inc;')
        original = self.main.read_bytes()
        with self.assertRaisesRegex(RuntimeError, 'external include'):
            self.install()
        self.assertEqual(self.main.read_bytes(), original)
        self.assertFalse(self.include.exists())
        self.write(extra, 'location /reports/ { proxy_pass http://reports; }')
        extra_before = extra.read_bytes()
        self.install()
        self.assertEqual(extra.read_bytes(), extra_before)
        self.assertIn('include server-extra.inc;', INSTALLER.read_text(self.main))

    def test_managed_include_cannot_be_loaded_at_http_level_by_wildcard(self):
        config = 'events {}\nhttp { include *.inc;\n' + self.server() + '}\n'
        self.write(self.main, config)
        with self.assertRaisesRegex(RuntimeError, 'outside the target server or by a wildcard'):
            self.install()
        self.assertEqual(INSTALLER.read_text(self.main), config)
        self.assertFalse(self.include.exists())
        self.assertEqual(self.backups(), [])

    def test_backups_are_not_loaded_by_broad_vhost_glob(self):
        self.write(self.main, 'events {}\nhttp { include vhosts/*; }\n')
        vhost = self.conf / 'vhosts' / 'site'
        self.write(vhost, self.server())
        fake = self.runner

        def check_active_config(command, **kwargs):
            INSTALLER.select_server(INSTALLER.active_configs(self.conf), HOST)
            return fake(command, **kwargs)

        self.runner = check_active_config
        self.install()
        self.assertEqual(list(vhost.parent.iterdir()), [vhost])
        self.assertEqual(len(self.backups()), 1)

    def test_relative_managed_include_is_recognized_without_duplicate(self):
        self.config()
        self.install()
        self.write(self.main, INSTALLER.read_text(self.main).replace(
            INSTALLER.quote_path(self.include), '"' + self.include.name + '"'))
        before = self.main.read_bytes()
        result = self.install()
        self.assertFalse(result['changed'])
        self.assertEqual(self.main.read_bytes(), before)

    def test_all_upstream_ports(self):
        ports = dict(CLOUD_PORT=24318, MCP_PORT=24319, KEYCLOAK_PORT=28081, ADMIN_PORT=24321)
        self.config()
        self.install(ports=ports)
        locations = self.managed_locations()
        for uri, service, upstream, _, _ in INSTALLER.ROUTES:
            proxies = [node.values for node in locations[uri].children if node.values[0] == 'proxy_pass']
            self.assertEqual(proxies, [('proxy_pass', f'http://127.0.0.1:{ports[service]}{upstream}')])

    def test_port_precedence_cli_environment_env_file_defaults(self):
        self.write(self.release / '.env.server',
                   'CLOUD_PORT="24318"\nexport MCP_PORT=24319 # local\nKEYCLOAK_PORT=28081\nADMIN_PORT=24321\n')
        actual = INSTALLER.effective_ports(self.release, {'CLOUD_PORT': '34318', 'MCP_PORT': '34319'},
                                           {'MCP_PORT': '44319', 'CLOUD_PORT': None})
        self.assertEqual(actual, dict(CLOUD_PORT=34318, MCP_PORT=44319, KEYCLOAK_PORT=28081, ADMIN_PORT=24321))
        external = self.base / 'chosen.env'
        self.write(external, 'ADMIN_PORT=34321\n')
        actual = INSTALLER.effective_ports(self.release, {}, {}, external)
        self.assertEqual(actual, dict(INSTALLER.DEFAULT_PORTS, ADMIN_PORT=34321))

    def test_invalid_ports_rejected_before_config_mutation(self):
        self.config()
        original = self.main.read_bytes()
        for invalid in ('0', '65536', '-1', '12.3', '14321;deny all', '', 'abc'):
            with self.subTest(invalid=invalid):
                with self.assertRaisesRegex(RuntimeError, 'ADMIN_PORT must be a port'):
                    self.install(ports=dict(INSTALLER.DEFAULT_PORTS, ADMIN_PORT=invalid))
                self.assertEqual(self.main.read_bytes(), original)
                self.assertFalse(self.include.exists())
        self.assertEqual(self.runner.calls, [])

    def test_cli_forwards_all_port_overrides_and_config_paths(self):
        self.config()
        args = [str(self.release), '--config-root', str(self.conf), '--nginx-binary', 'fixture-nginx',
                '--cloud-port', '24318', '--mcp-port', '24319', '--keycloak-port', '28081', '--admin-port', '24321']
        with mock.patch.dict(os.environ, {}, clear=True), contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(INSTALLER.main(args, self.runner), 0)
        include = INSTALLER.read_text(self.include)
        for port in (24318, 24319, 28081, 24321):
            self.assertIn(f'http://127.0.0.1:{port}/', include)

    def test_restricted_template_acl_cannot_open_admin(self):
        template = self.release / 'deploy' / TEMPLATE
        self.write(template, INSTALLER.read_text(template).replace('allow 127.0.0.1;', 'allow all;')
                   .replace('allow ::1;', 'deny 127.0.0.1;'))
        self.config()
        self.install()
        self.assert_restricted()

    def test_restricted_locations_override_inherited_satisfy_any(self):
        self.config('satisfy any;\nauth_basic "existing authentication";')
        self.install()
        self.assertIn('satisfy any;', INSTALLER.read_text(self.main))
        self.assert_restricted()

    def test_repeat_is_byte_idempotent_without_backup_or_reload(self):
        self.config()
        self.install()
        before = (self.main.read_bytes(), self.include.read_bytes(), self.backups())
        self.runner.calls.clear()
        result = self.install()
        self.assertFalse(result['changed'])
        self.assertEqual((self.main.read_bytes(), self.include.read_bytes(), self.backups()), before)
        self.assertEqual(self.runner.calls, [['fixture-nginx', '-t', '-c', str(self.main)]])

    def test_port_change_updates_only_managed_include(self):
        self.config('location /reports/ { proxy_pass http://reports; }')
        self.install()
        original = self.main.read_bytes()
        result = self.install(ports=dict(INSTALLER.DEFAULT_PORTS, ADMIN_PORT=24321))
        self.assertTrue(result['changed'])
        self.assertEqual(self.main.read_bytes(), original)
        self.assertIn('http://127.0.0.1:24321/admin/', INSTALLER.read_text(self.include))
        self.assertEqual(len(result['backups']), 1)
        self.assert_restricted()

    def test_failed_config_check_restores_original_and_removes_new_include(self):
        self.config()
        original = self.main.read_bytes()
        self.runner = FakeNginx([1])
        with self.assertRaisesRegex(RuntimeError, 'configuration test failed.*restored'):
            self.install()
        self.assertEqual(self.main.read_bytes(), original)
        self.assertFalse(self.include.exists())
        self.assertEqual(len(self.runner.calls), 1)
        self.assertEqual(self.backups()[0].read_bytes(), original)

    def test_failed_update_restores_existing_include(self):
        self.config()
        self.install()
        before = (self.main.read_bytes(), self.include.read_bytes())
        self.runner = FakeNginx([1])
        with self.assertRaisesRegex(RuntimeError, 'configuration test failed.*restored'):
            self.install(ports=dict(INSTALLER.DEFAULT_PORTS, ADMIN_PORT=24321))
        self.assertEqual((self.main.read_bytes(), self.include.read_bytes()), before)
        self.assertEqual(len(self.runner.calls), 1)

    def test_failed_reload_and_runner_exceptions_restore_both_files(self):
        self.config()
        original = self.main.read_bytes()
        for responses, expected in (([0, 1], 'reload failed'),
                                    ([OSError('fixture executable missing')], 'executable missing'),
                                    ([0, OSError('fixture reload error')], 'reload error')):
            with self.subTest(responses=responses):
                self.runner = FakeNginx(responses)
                with self.assertRaisesRegex(RuntimeError, expected + '.*restored'):
                    self.install()
                self.assertEqual(self.main.read_bytes(), original)
                self.assertFalse(self.include.exists())

    def test_malformed_configuration_is_not_modified(self):
        self.write(self.main, 'events {}\nhttp { server { listen 443 ssl;')
        original = self.main.read_bytes()
        with self.assertRaisesRegex(RuntimeError, 'Unclosed Nginx block'):
            self.install()
        self.assertEqual(self.main.read_bytes(), original)
        self.assertEqual(self.backups(), [])
        self.assertEqual(self.runner.calls, [])

    def test_invalid_owned_template_is_rejected_before_writing(self):
        self.config()
        original = self.main.read_bytes()
        template = self.release / 'deploy' / TEMPLATE
        self.write(template, INSTALLER.read_text(template) + '\nlocation /unrelated/ { return 200; }\n')
        with self.assertRaisesRegex(RuntimeError, 'exactly the known BossTodo locations'):
            self.install()
        self.assertEqual(self.main.read_bytes(), original)
        self.assertFalse(self.include.exists())


if __name__ == '__main__':
    unittest.main(verbosity=2)
