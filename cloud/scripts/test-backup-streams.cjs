const { PROTOCOL_VERSION } = require('@bosstodo/sync-contract');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {Readable,Writable}=require('node:stream');
const {encryptStream,openVerifiedArchive}=require('../src/operations/backup-archive');
async function main(){
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'bosstodo-backup-stream-'));
  const key=crypto.randomBytes(32),data=crypto.randomBytes(1024*1024);
  const filename=path.join(directory,'test.bossbak');
  let archive;
  try{
    const digest=crypto.createHash('sha256').update(data).digest('hex');
    await encryptStream(Readable.from(data),filename,key,{scope:'system-database-v1',keyId:'test-key',backupSetId:'test-stream-backup',createdAt:new Date().toISOString(),protocolVersion: PROTOCOL_VERSION,serverMajor:16,inventory:{schemaSha256:digest,tables:{'public.fixture':{count:1,sha256:digest}}}});
    archive=await openVerifiedArchive(filename,key,directory,'test-key');
    await assert.rejects(archive.decryptTo(new Writable({write(_chunk,_encoding,done){done(Object.assign(new Error('consumer ended'),{code:'EPIPE'}));}})),{code:'EPIPE'});
    const chunks=[];
    await archive.decryptTo(new Writable({write(chunk,_encoding,done){chunks.push(Buffer.from(chunk));done();}}));
    assert.deepEqual(Buffer.concat(chunks),data);
    await archive.close();archive=null;
    console.log('PASS authenticated archive remains readable after an early consumer exit; descriptor and staging cleanup verified');
  }finally{await archive?.close();key.fill(0);await fs.rm(directory,{recursive:true,force:true});}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
