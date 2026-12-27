const fs=require('node:fs');
const path=require('node:path');
const {SCOPES}=require('../src/agent-domain-service');
const root=path.resolve(__dirname,'..');
const realm=JSON.parse(fs.readFileSync(path.join(root,'docker/keycloak/bosstodo-realm.json'),'utf8'));
realm.realm='bosstodo-mcp';
realm.clientScopes=SCOPES.map(name=>({name,protocol:'openid-connect',attributes:{'include.in.token.scope':'true','display.on.consent.screen':'true'}}));
const mapper=(name,protocolMapper,config={})=>({name,protocol:'openid-connect',protocolMapper,config:{'access.token.claim':'true','id.token.claim':'true','userinfo.token.claim':'true',...config}});
realm.clientScopes.push(
  {name:'basic',protocol:'openid-connect',protocolMappers:[mapper('sub','oidc-sub-mapper'),mapper('auth_time','oidc-usersessionmodel-note-mapper',{'claim.name':'auth_time','jsonType.label':'long','user.session.note':'AUTH_TIME'})]},
  {name:'email',protocol:'openid-connect',protocolMappers:[mapper('email','oidc-usermodel-attribute-mapper',{'user.attribute':'email','claim.name':'email','jsonType.label':'String'}),mapper('email verified','oidc-usermodel-property-mapper',{'user.attribute':'emailVerified','claim.name':'email_verified','jsonType.label':'boolean'})]},
  {name:'profile',protocol:'openid-connect',protocolMappers:[mapper('username','oidc-usermodel-attribute-mapper',{'user.attribute':'username','claim.name':'preferred_username','jsonType.label':'String'}),mapper('full name','oidc-full-name-mapper')]}
);
const desktop=realm.clients[0];
desktop.webOrigins=['+'];
realm.clients.push({...structuredClone(desktop),clientId:'bosstodo-codex',name:'BossTodo MCP local test',consentRequired:true,
  defaultClientScopes:[...desktop.defaultClientScopes,...SCOPES]});
fs.mkdirSync(path.join(root,'docker/local-keycloak'),{recursive:true});
fs.writeFileSync(path.join(root,'docker/local-keycloak/bosstodo-mcp-realm.json'),JSON.stringify(realm,null,2)+'\n','utf8');
