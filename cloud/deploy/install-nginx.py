#!/usr/bin/env python3
import argparse
from collections import namedtuple
import fnmatch
import glob
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
import tempfile
import uuid


MARKER = '# Managed by BossTodo deploy/install-nginx.py.\n'
DEFAULT_PORTS = dict(CLOUD_PORT=14318, MCP_PORT=14319, KEYCLOAK_PORT=18081, ADMIN_PORT=14321)
# URI, upstream service, upstream URI, location modifier, loopback-only access.
ROUTES = [
    ('/bosstodo/identity/realms/bosstodo-admin/', 'KEYCLOAK_PORT', '/realms/bosstodo-admin/', '^~', True),
    ('/bosstodo/identity/', 'KEYCLOAK_PORT', '/', '^~', False),
    ('/bosstodo/mcp', 'MCP_PORT', '/mcp', '=', False),
    ('/bosstodo/mcp/', 'MCP_PORT', '/mcp/', '^~', False),
    ('/bosstodo/admin/', 'ADMIN_PORT', '/admin/', '^~', True),
    ('/bosstodo/releases/', 'ADMIN_PORT', '/releases/', '^~', False),
    ('/bosstodo/', 'CLOUD_PORT', '/', '^~', False),
]
ALLOWED_DIRECTIVES = {
    'proxy_pass', 'proxy_http_version', 'proxy_set_header', 'proxy_buffering',
    'proxy_read_timeout', 'client_max_body_size', 'allow', 'deny', 'satisfy',
}


class Token(namedtuple('TokenBase', 'value start end symbol')):
    __slots__ = ()

    def __new__(cls, value, start, end, symbol=False):
        return super(Token, cls).__new__(cls, value, start, end, symbol)


class Directive(namedtuple('DirectiveBase', 'words start end children opening')):
    __slots__ = ()

    def __new__(cls, words, start, end, children=None, opening=None):
        return super(Directive, cls).__new__(cls, words, start, end, children, opening)

    @property
    def values(self):
        return tuple(word.value for word in self.words)


def tokens(text):
    result = []
    position = 0
    while position < len(text):
        character = text[position]
        if character.isspace() or (position == 0 and character == '\ufeff'):
            position += 1
            continue
        if character == '#':
            newline = text.find('\n', position)
            position = len(text) if newline < 0 else newline + 1
            continue
        start = position
        if character in '{};':
            result.append(Token(character, position, position + 1, True))
            position += 1
            continue
        value = []
        while position < len(text) and not text[position].isspace() and text[position] not in '{};#':
            character = text[position]
            if character in "\"'":
                quote = character
                position += 1
                while position < len(text) and text[position] != quote:
                    if text[position] == '\\':
                        position += 1
                        if position == len(text):
                            raise RuntimeError('Unterminated Nginx escape')
                    value.append(text[position])
                    position += 1
                if position == len(text):
                    raise RuntimeError('Unterminated Nginx quote')
                position += 1
            elif character == '\\':
                position += 1
                if position == len(text):
                    raise RuntimeError('Unterminated Nginx escape')
                value.append(text[position])
                position += 1
            elif text.startswith('${', position):
                end = text.find('}', position + 2)
                if end < 0:
                    raise RuntimeError('Unterminated Nginx variable')
                value.append(text[position:end + 1])
                position = end + 1
            else:
                value.append(character)
                position += 1
        result.append(Token(''.join(value), start, position))
    return result


def parse(text):
    stream = tokens(text)
    position = 0

    def block(nested=False):
        nonlocal position
        result = []
        while position < len(stream):
            if stream[position].symbol and stream[position].value == '}':
                if not nested:
                    raise RuntimeError('Unexpected Nginx closing brace')
                position += 1
                return result
            words = []
            while position < len(stream) and not stream[position].symbol:
                words.append(stream[position])
                position += 1
            if not words or position == len(stream):
                raise RuntimeError('Incomplete Nginx directive')
            delimiter = stream[position]
            position += 1
            if delimiter.value == ';':
                result.append(Directive(words, words[0].start, delimiter.end))
            elif delimiter.value == '{':
                children = block(True)
                result.append(Directive(words, words[0].start, stream[position - 1].end, children, delimiter))
            else:
                raise RuntimeError('Missing Nginx directive terminator')
        if nested:
            raise RuntimeError('Unclosed Nginx block')
        return result

    return block()


def walk(directives):
    for directive in directives:
        yield directive
        yield from walk(directive.children or [])


def replace_spans(text, edits):
    boundary = len(text)
    for start, end, replacement in sorted(edits, reverse=True):
        if end > boundary or start > end:
            raise RuntimeError('Overlapping Nginx edits')
        text = text[:start] + replacement + text[end:]
        boundary = start
    return text


def read_text(filename):
    # Preserve unrelated bytes, including CRLF, instead of universal-newline conversion.
    return filename.read_bytes().decode('utf-8')


def include_pattern(directive, config_root):
    if directive.values[0] != 'include' or len(directive.words) != 2:
        return None
    pattern = Path(directive.values[1])
    return pattern if pattern.is_absolute() else config_root / pattern


def active_configs(config_root):
    loaded = {}

    def visit(filename):
        filename = filename.resolve()
        if filename in loaded:
            return
        text = read_text(filename)
        directives = parse(text)
        loaded[filename] = (text, directives)
        for directive in walk(directives):
            pattern = include_pattern(directive, config_root)
            if pattern is not None:
                for match in sorted(glob.glob(str(pattern))):
                    if Path(match).is_file():
                        visit(Path(match))

    visit(config_root / 'nginx.conf')
    return loaded


def select_server(configs, hostname):
    matches = []
    for filename, (text, directives) in configs.items():
        for directive in walk(directives):
            if directive.values != ('server',) or directive.children is None:
                continue
            names = [child.values[1:] for child in directive.children if child.values[0] == 'server_name']
            listens = [child.values[1:] for child in directive.children if child.values[0] == 'listen']
            if any(hostname in group for group in names) and any('ssl' in group for group in listens):
                matches.append((filename, text, directive))
    if len(matches) != 1:
        raise RuntimeError(f'Expected exactly one explicit HTTPS server for {hostname}; found {len(matches)}')
    return matches[0]


def location_uri(directive):
    values = directive.values
    if values[0] != 'location' or directive.children is None:
        return None
    if len(values) == 2:
        return values[1]
    if len(values) == 3 and values[1] in ('=', '^~'):
        return values[2]
    return None


def render_include(release, ports):
    source = read_text(release / 'deploy' / 'nginx-bosstodo-locations.conf')
    directives = parse(source)
    by_uri = {location_uri(node): node for node in directives}
    if len(by_uri) != len(ROUTES) or len(directives) != len(ROUTES) or set(by_uri) != {route[0] for route in ROUTES}:
        raise RuntimeError('Release Nginx templates must contain exactly the known BossTodo locations')
    rendered = [MARKER.rstrip()]
    for uri, service, upstream, modifier, restricted in ROUTES:
        node = by_uri[uri]
        if any(child.children is not None or child.values[0] not in ALLOWED_DIRECTIVES for child in node.children):
            raise RuntimeError(f'Unexpected directive in owned template {uri}')
        proxies = [child for child in node.children if child.values[0] == 'proxy_pass']
        if len(proxies) != 1 or len(proxies[0].words) != 2:
            raise RuntimeError(f'Expected one proxy_pass in {uri}')
        variants = [(uri, upstream, modifier)]
        if restricted:
            variants.insert(0, (uri.rstrip('/'), upstream.rstrip('/'), '='))
        for public_uri, upstream_uri, match_modifier in variants:
            edits = [(node.start, node.opening.start, f'location {match_modifier} {public_uri} '),
                     (proxies[0].words[1].start, proxies[0].words[1].end,
                      f'http://127.0.0.1:{ports[service]}{upstream_uri}')]
            if restricted:
                # Return/rewrite directives would bypass access checks and are excluded above.
                edits.extend((child.start, child.end, '') for child in node.children
                             if child.values[0] in ('allow', 'deny', 'satisfy'))
                edits.append((node.opening.end, node.opening.end,
                              '\n    satisfy all;\n    allow 127.0.0.1;\n    allow ::1;\n    deny all;'))
            relative = [(start - node.start, end - node.start, value) for start, end, value in edits]
            rendered.append(replace_spans(source[node.start:node.end], relative))
    return '\n\n'.join(rendered) + '\n'


def quote_path(filename):
    return '"' + filename.as_posix().replace('\\', '\\\\').replace('"', '\\"').replace('$', '\\$') + '"'


def protected_subpath(uri):
    return uri is not None and any((uri == route[0].rstrip('/') or uri.startswith(route[0])) for route in ROUTES if route[4])


def verify_includes(configs, config, server, config_root, include):
    for filename, (_, directives) in configs.items():
        for node in walk(directives):
            pattern = include_pattern(node, config_root)
            if pattern is not None and fnmatch.fnmatchcase(include.as_posix(), pattern.resolve().as_posix()):
                if (pattern.resolve() != include or filename != config or node not in server.children):
                    raise RuntimeError('Managed include is referenced outside the target server or by a wildcard')

    def check_included(nodes, seen):
        for node in nodes:
            pattern = include_pattern(node, config_root)
            if pattern is None or pattern.resolve() == include:
                continue
            for match in sorted(glob.glob(str(pattern))):
                filename = Path(match).resolve()
                if not filename.is_file():
                    continue
                if filename in seen:
                    raise RuntimeError('Circular include in the target server')
                included = configs[filename][1]
                for child in included:
                    uri = location_uri(child)
                    if uri in {route[0] for route in ROUTES} or protected_subpath(uri):
                        raise RuntimeError(f'Refusing to replace BossTodo locations from an external include: {filename}')
                check_included(included, seen | {filename})

    check_included(server.children, {config})


def server_update(text, server, include):
    routes = {uri for uri, *_ in ROUTES}
    routes.update(uri.rstrip('/') for uri, _, _, _, restricted in ROUTES if restricted)
    edits = []
    installed = False
    for child in server.children:
        pattern = include_pattern(child, include.parent)
        if pattern is not None and pattern.resolve() == include:
            if installed:
                edits.append((child.start, child.end, ''))
            installed = True
        uri = location_uri(child)
        if uri in routes or protected_subpath(uri):
            raise RuntimeError(f'Refusing a location with unverified ownership: {uri}')
    if not installed:
        position = server.children[0].start if server.children else server.opening.end
        indentation = text[text.rfind('\n', 0, position) + 1:position]
        if indentation.strip():
            indentation = '    '
        edits.append((position, position, f'include {quote_path(include)};\n{indentation}'))
    return replace_spans(text, edits)


def atomic_write(filename, data, mode):
    filename.parent.mkdir(parents=True, exist_ok=True)
    descriptor, temporary = tempfile.mkstemp(prefix=f'.{filename.name}.', dir=filename.parent)
    try:
        with os.fdopen(descriptor, 'wb') as output:
            output.write(data)
        os.chmod(temporary, mode)
        os.replace(temporary, filename)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def install(release, config_root=Path('/usr/local/nginx/conf'),
            nginx_binary='/usr/local/nginx/sbin/nginx', hostname='ai.zhongcaowa.cn', ports=None, runner=None):
    runner = runner or subprocess.run
    ports = validated_ports(ports or DEFAULT_PORTS)
    if not re.fullmatch(r'[A-Za-z0-9.-]+', hostname):
        raise RuntimeError('Invalid target server name')
    config_root = Path(config_root).resolve()
    configs = active_configs(config_root)
    config, current, server = select_server(configs, hostname)
    include = config_root / f'bosstodo-{hostname}.locations.inc'
    if include.is_symlink() or (include.exists() and not read_text(include).startswith(MARKER)):
        raise RuntimeError('Refusing to overwrite an unmanaged BossTodo include')
    verify_includes(configs, config, server, config_root, include)
    desired = {include: render_include(Path(release), ports).encode('utf-8'),
               config: server_update(current, server, include).encode('utf-8')}
    snapshots = {filename: (filename.read_bytes(), stat.S_IMODE(filename.stat().st_mode))
                 if filename.exists() else None for filename in desired}
    changed = [filename for filename, data in desired.items()
               if snapshots[filename] is None or snapshots[filename][0] != data]
    backups = []
    written = []
    try:
        for filename in changed:
            snapshot = snapshots[filename]
            if snapshot:
                # Keep backups outside active include directories, including vhosts/* globs.
                backup = config_root.parent / 'bosstodo-nginx-backups' / uuid.uuid4().hex / filename.name
                backup.parent.mkdir(parents=True, mode=0o700)
                with backup.open('xb') as output:
                    output.write(snapshot[0])
                os.chmod(backup, snapshot[1])
                backups.append(backup)
            atomic_write(filename, desired[filename], snapshot[1] if snapshot else 0o644)
            written.append(filename)
        command = [str(nginx_binary), '-t', '-c', str(config_root / 'nginx.conf')]
        check = runner(command, stdout=subprocess.PIPE, stderr=subprocess.PIPE, universal_newlines=True)
        if check.returncode:
            raise RuntimeError('Nginx configuration test failed: ' + str(check.stderr or check.stdout or '').strip())
        if changed:
            reload = runner([str(nginx_binary), '-s', 'reload', '-c', str(config_root / 'nginx.conf')],
                            stdout=subprocess.PIPE, stderr=subprocess.PIPE, universal_newlines=True)
            if reload.returncode:
                raise RuntimeError('Nginx reload failed: ' + str(reload.stderr or reload.stdout or '').strip())
    except BaseException as error:
        for filename in reversed(written):
            snapshot = snapshots[filename]
            if snapshot is None:
                filename.unlink()
            else:
                atomic_write(filename, snapshot[0], snapshot[1])
        raise RuntimeError(f'{error}; original configuration files restored') from error
    return dict(changed=bool(changed), config=config, include=include, backups=backups, ports=ports)


def validated_ports(values):
    result = {}
    for name in DEFAULT_PORTS:
        value = str(values[name])
        if not re.fullmatch(r'[0-9]{1,5}', value) or not 1 <= int(value) <= 65535:
            raise RuntimeError(f'{name} must be a port from 1 to 65535')
        result[name] = int(value)
    return result


def effective_ports(release, environment, overrides, env_file=None):
    values = dict(DEFAULT_PORTS)
    filename = Path(env_file) if env_file else release / '.env.server'
    if env_file or filename.exists():
        for line in read_text(filename).splitlines():
            match = re.fullmatch(r'\s*(?:export\s+)?([A-Z_]+)\s*=\s*(.*?)\s*', line)
            if match and match[1] in values:
                value = match[2].split(' #', 1)[0].strip()
                if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
                    value = value[1:-1]
                values[match[1]] = value
    values.update((name, environment[name]) for name in values if name in environment)
    values.update((name, value) for name, value in overrides.items() if value is not None)
    return validated_ports(values)


def main(argv=None, runner=None):
    parser = argparse.ArgumentParser(description='Install managed BossTodo locations in one existing HTTPS server.')
    parser.add_argument('release', type=Path)
    parser.add_argument('--config-root', type=Path, default=Path('/usr/local/nginx/conf'))
    parser.add_argument('--nginx-binary', default='/usr/local/nginx/sbin/nginx')
    parser.add_argument('--server-name', default='ai.zhongcaowa.cn')
    parser.add_argument('--env-file', type=Path)
    for name in DEFAULT_PORTS:
        parser.add_argument('--' + name.lower().replace('_', '-'))
    arguments = parser.parse_args(argv)
    release = arguments.release.resolve()
    overrides = {name: getattr(arguments, name.lower()) for name in DEFAULT_PORTS}
    ports = effective_ports(release, os.environ, overrides, arguments.env_file)
    result = install(release, arguments.config_root, arguments.nginx_binary, arguments.server_name, ports, runner)
    print(f'BossTodo Nginx {"updated and reloaded" if result["changed"] else "already current; configuration verified"}; '
          f'include={result["include"]}; ports={ports}')
    return 0


if __name__ == '__main__':
    try:
        raise SystemExit(main())
    except RuntimeError as error:
        print(str(error), file=sys.stderr)
        raise SystemExit(1)
