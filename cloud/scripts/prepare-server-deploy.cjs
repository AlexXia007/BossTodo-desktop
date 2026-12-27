const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { bootstrapCredential } = require('./lib/admin-bootstrap-credential');
const { installRealmProfile } = require('./lib/admin-user-profile.cjs');

const root = path.resolve(__dirname, '..');
const output = path.resolve(process.argv[2] || path.join(root, 'output', 'server-deploy'));
const publicOrigin = String(process.argv[3] || 'https://ai.zhongcaowa.cn/bosstodo').replace(/\/$/, '');
const ownerEmail = String(process.argv[4] || 'boss@zhongcaowa.cn').trim();
const randomSecret = () => crypto.randomBytes(32).toString('base64url');
const ownerPassword = randomSecret();
const adminIdentityClientSecret=randomSecret();
const adminOidcClientSecret=randomSecret();

fs.mkdirSync(path.dirname(output), { recursive: true });
fs.mkdirSync(output);
fs.mkdirSync(path.join(output, 'docker', 'server-init'), { recursive: true });
fs.mkdirSync(path.join(output, 'docker', 'server-keycloak'), { recursive: true });

const secrets = {
  POSTGRES_ADMIN_PASSWORD: randomSecret(),
  BOSSTODO_APP_PASSWORD: randomSecret(),
  KEYCLOAK_DB_PASSWORD: randomSecret(),
  REMINDER_WORKER_PASSWORD: randomSecret(),
  OBSERVABILITY_TOKEN: randomSecret(),
  BOSSTODO_AGENT_TOKEN_SECRET: randomSecret(),
  PUSH_SINK_TOKEN: randomSecret(),
  BACKUP_OPERATOR_PASSWORD: randomSecret(),
  PLATFORM_ADMIN_PASSWORD: randomSecret(),ADMIN_IDENTITY_CLIENT_SECRET:adminIdentityClientSecret,
  ADMIN_OIDC_CLIENT_SECRET:adminOidcClientSecret
};
const env = [
  `PUBLIC_ORIGIN=${publicOrigin}`,
  'CLOUD_REGION=aliyun-cn',
  'CLOUD_PORT=14318',
  'MCP_PORT=14319',
  'KEYCLOAK_PORT=18081',
  'OIDC_REQUIRE_EMAIL_VERIFIED=false',
  'PUSH_SINK_PORT=14320',
  'ADMIN_PORT=14321',
  `ADMIN_BACKUP_SET_ID=server-${crypto.createHash('sha256').update(publicOrigin).digest('hex').slice(0,24)}`,
  'ADMIN_BOOTSTRAP_USERNAME=admin',
  'ADMIN_BOOTSTRAP_PASSWORD=123456',
  ...Object.entries(secrets).map(([key, value]) => `${key}=${value}`)
].join('\n') + '\n';
fs.writeFileSync(path.join(output, '.env.server'), env, { encoding: 'utf8', mode: 0o600 });
fs.mkdirSync(path.join(output, 'secrets'), { mode: 0o700 });
fs.writeFileSync(path.join(output, 'secrets', 'system-backup.key'), crypto.randomBytes(32).toString('base64'), { encoding: 'utf8', mode: 0o600 });
fs.writeFileSync(path.join(output, 'initial-account.txt'), [
  `账号：${ownerEmail}`,
  `初始密码：${ownerPassword}`,
  '管理后台：',
  '账号：admin',
  '初始密码：123456（首次登录必须修改，至少 8 位）',
  '首次登录后请立即修改密码。',
  '此文件只用于首次部署交接，不要提交到仓库或发送到聊天。',
  ''
].join('\n'), { encoding: 'utf8', mode: 0o600 });

const realm = JSON.parse(fs.readFileSync(path.join(root, 'config', 'identity-realm.json'), 'utf8'));
realm.realm = 'bosstodo';
realm.displayName = 'BossTodo云端';
realm.sslRequired = 'external';
realm.registrationAllowed = true;
realm.registrationEmailAsUsername = true;
// SMTP is not part of this deployment yet; keep registration usable while
// leaving email verification as a separate production hardening step.
realm.verifyEmail = false;
realm.resetPasswordAllowed = false;
realm.users = [{
  username: ownerEmail,
  email: ownerEmail,
  emailVerified: true,
  enabled: true,
  realmRoles: ['offline_access'],
  firstName: '老板',
  lastName: '老板',
  credentials: [{ type: 'password', value: ownerPassword, temporary: true }]
},{username:'service-account-bosstodo-admin-service',serviceAccountClientId:'bosstodo-admin-service',enabled:true,clientRoles:{'realm-management':['manage-users','query-users','view-users']}}];
realm.clients.push({clientId:'bosstodo-admin-service',name:'BossTodo 管理服务账号操作',protocol:'openid-connect',publicClient:false,secret:adminIdentityClientSecret,standardFlowEnabled:false,implicitFlowEnabled:false,directAccessGrantsEnabled:false,serviceAccountsEnabled:true,fullScopeAllowed:false,defaultClientScopes:['roles']});
realm.clientScopeMappings={...(realm.clientScopeMappings||{}),'realm-management':[{client:'bosstodo-admin-service',roles:['manage-users','query-users','view-users']}]};
for (const client of realm.clients || []) {
  if (client.clientId === 'bosstodo-desktop') {
    client.redirectUris = [...new Set([...(client.redirectUris || []), `${publicOrigin}/account/agents`])];
    client.webOrigins = [publicOrigin];
  }
  if (client.clientId === 'bosstodo-codex') {
    client.redirectUris = [...new Set([...(client.redirectUris || []), `${publicOrigin}/account/agents`])];
    client.webOrigins = [publicOrigin];
  }
}
fs.writeFileSync(path.join(output, 'docker', 'server-keycloak', 'bosstodo-realm.json'), JSON.stringify(installRealmProfile(realm), null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
const adminRealm={realm:'bosstodo-admin',displayName:'BossTodo 管理后台',enabled:true,sslRequired:'external',registrationAllowed:false,loginWithEmailAllowed:false,rememberMe:false,bruteForceProtected:true,failureFactor:5,waitIncrementSeconds:60,maxFailureWaitSeconds:900,passwordPolicy:'length(8) and notUsername and notEmail',accessTokenLifespan:300,roles:{realm:[{name:'bosstodo-admin',description:'BossTodo platform administrator'}]},users:[{username:'admin',email:'admin@bosstodo.local',emailVerified:true,enabled:true,realmRoles:['bosstodo-admin'],requiredActions:['UPDATE_PASSWORD'],credentials:[{type:'password',value:'123456',temporary:true}]}],clients:[{clientId:'bosstodo-admin',name:'BossTodo 管理后台',protocol:'openid-connect',publicClient:false,secret:adminOidcClientSecret,standardFlowEnabled:true,implicitFlowEnabled:false,directAccessGrantsEnabled:false,serviceAccountsEnabled:false,fullScopeAllowed:true,redirectUris:[`${publicOrigin}/admin/auth/callback`],webOrigins:[publicOrigin],attributes:{'pkce.code.challenge.method':'S256'},protocolMappers:[{name:'platform-admin-role',protocol:'openid-connect',protocolMapper:'oidc-usermodel-realm-role-mapper',consentRequired:false,config:{'multivalued':'true','userinfo.token.claim':'true','id.token.claim':'true','access.token.claim':'true','claim.name':'realm_access.roles','jsonType.label':'String'}},{name:'bosstodo-admin-audience',protocol:'openid-connect',protocolMapper:'oidc-audience-mapper',consentRequired:false,config:{'included.custom.audience':'bosstodo-admin','access.token.claim':'true','id.token.claim':'false'}}]}]};
adminRealm.users[0].credentials = [bootstrapCredential()];
fs.writeFileSync(path.join(output,'docker','server-keycloak','bosstodo-admin-realm.json'),JSON.stringify(adminRealm,null,2)+'\n',{encoding:'utf8',mode:0o600});

for (const relative of ['Dockerfile', '.dockerignore', 'package.json', 'package-lock.json', 'docker-compose.server.yml']) {
  fs.copyFileSync(path.join(root, relative), path.join(output, relative));
}
for (const relative of ['docker/keycloak', 'docker/server-init', 'scripts', 'src', 'vendor', 'identity-provider','admin-ui']) {
  fs.cpSync(path.join(root, relative), path.join(output, relative), { recursive: true,
    filter: source => !path.relative(root, source).split(path.sep).some(segment =>
      ['node_modules', 'output', 'dist', '.runtime', '.git'].includes(segment)) });
}
fs.copyFileSync(path.join(root, 'docker', 'server-init', '001-server-roles.sh'), path.join(output, 'docker', 'server-init', '001-server-roles.sh'));
fs.chmodSync(path.join(output, 'docker', 'server-init', '001-server-roles.sh'), 0o755);
fs.mkdirSync(path.join(output, 'deploy'), { recursive: true });
fs.copyFileSync(path.join(root, 'deploy', 'nginx-bosstodo-locations.conf'), path.join(output, 'deploy', 'nginx-bosstodo-locations.conf'));

console.log(JSON.stringify({ output, publicOrigin, ownerEmail, initialAccountFile: path.join(output, 'initial-account.txt') }));
