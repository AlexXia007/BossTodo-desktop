const fs = require('node:fs/promises');
const { Pool } = require('pg');
const { createAdminApp } = require('./app');
const { AdminAuth } = require('./auth');
const { AdminIdentity } = require('./identity');
const { AdminStore } = require('./store');
const { AdminUsers } = require('./users');
const { AdminReleases } = require('./releases');
const { AdminBackups } = require('./backups');
const { SystemBackup } = require('../operations/system-backup');
const crypto = require('node:crypto');
const path = require('node:path');

async function main() {
  const required=['ADMIN_DATABASE_URL','ADMIN_OIDC_ISSUER','ADMIN_OIDC_AUDIENCE','ADMIN_OIDC_CLIENT_ID','ADMIN_OIDC_JWKS_URL','ADMIN_OIDC_TOKEN_URL','ADMIN_OIDC_AUTHORIZE_URL','ADMIN_PUBLIC_ORIGIN','ADMIN_IDENTITY_BASE_URL','ADMIN_IDENTITY_REALM','ADMIN_IDENTITY_CLIENT_ID','ADMIN_IDENTITY_CLIENT_SECRET','ADMIN_RELEASE_DIR'];
  for(const key of required)if(!process.env[key])throw new Error(`Missing required configuration: ${key}`);
  const pool=new Pool({connectionString:process.env.ADMIN_DATABASE_URL,max:8,connectionTimeoutMillis:5000});
  const store=new AdminStore(pool);
  const auth=new AdminAuth({pool,issuer:process.env.ADMIN_OIDC_ISSUER,audience:process.env.ADMIN_OIDC_AUDIENCE,clientId:process.env.ADMIN_OIDC_CLIENT_ID,clientSecret:process.env.ADMIN_OIDC_CLIENT_SECRET,jwksUrl:process.env.ADMIN_OIDC_JWKS_URL,tokenUrl:process.env.ADMIN_OIDC_TOKEN_URL,authorizeUrl:process.env.ADMIN_OIDC_AUTHORIZE_URL,publicOrigin:process.env.ADMIN_PUBLIC_ORIGIN,secure:!process.env.ADMIN_PUBLIC_ORIGIN.startsWith('http://127.0.0.1')});
  const identity=new AdminIdentity({baseUrl:process.env.ADMIN_IDENTITY_BASE_URL,realm:process.env.ADMIN_IDENTITY_REALM,clientId:process.env.ADMIN_IDENTITY_CLIENT_ID,clientSecret:process.env.ADMIN_IDENTITY_CLIENT_SECRET});
  const users=new AdminUsers({store,identity,issuer:process.env.OIDC_ISSUER});
  const releases=new AdminReleases({store,directory:process.env.ADMIN_RELEASE_DIR,publicOrigin:process.env.ADMIN_RELEASE_PUBLIC_ORIGIN||process.env.ADMIN_PUBLIC_ORIGIN.replace(/\/admin\/?$/,'')});
  await fs.mkdir(process.env.ADMIN_RELEASE_DIR,{recursive:true});
  let driver=null;
  if(process.env.ADMIN_BACKUP_BUSINESS_URL){
    const directory=process.env.ADMIN_BACKUP_DIR;
    const keyFile=process.env.ADMIN_BACKUP_KEY_FILE;
    if(!directory||!keyFile||!path.isAbsolute(directory)||!path.isAbsolute(keyFile))throw new Error('Absolute backup directory and key file are required');
    await fs.mkdir(directory,{recursive:true,mode:0o700});
    if(process.env.ADMIN_BACKUP_INITIALIZE_LOCAL_KEY==='true'){
      try{await fs.writeFile(keyFile,crypto.randomBytes(32).toString('base64'),{flag:'wx',mode:0o600});}
      catch(error){if(error.code!=='EEXIST')throw error;}
    }
    driver=new SystemBackup({directory,keyFile,keyId:process.env.ADMIN_BACKUP_KEY_ID||'system-v1',
      backupSetId:process.env.ADMIN_BACKUP_SET_ID,binDir:process.env.ADMIN_BACKUP_BIN_DIR||'/usr/lib/postgresql/16/bin',
      businessUrl:process.env.ADMIN_BACKUP_BUSINESS_URL,identityUrl:process.env.ADMIN_BACKUP_IDENTITY_URL,
      restoreUrl:process.env.ADMIN_BACKUP_RESTORE_URL,allowPrivateNetwork:process.env.ADMIN_BACKUP_PRIVATE_NETWORK==='true'});
  }
  const backups=new AdminBackups({store,driver});
  const app=createAdminApp({pool,auth,users,releases,backups,publicOrigin:process.env.ADMIN_PUBLIC_ORIGIN});
  const host=process.env.HOST||'0.0.0.0',port=Number(process.env.ADMIN_PORT||4321);
  await app.listen({host,port});
  console.log('BossTodo admin service started');
}
main().catch(error=>{console.error('BossTodo admin service startup failed');console.error(error?.stack||error);process.exitCode=1;});
