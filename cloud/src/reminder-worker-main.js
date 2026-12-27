const { Pool } = require('pg');
const { ReminderWorker, nextPollDelay } = require('./reminder-worker');
const { loadSecret } = require('./secrets');
const { APNsSink } = require('./reminders/apns-sink');
const { FCMSink } = require('./reminders/fcm-sink');

async function main() {
  const provider = process.env.REMINDER_PUSH_PROVIDER || 'push-test';
  if (!process.env.DATABASE_URL) throw new Error('Missing worker configuration');
  if (!['push-test', 'apns', 'fcm'].includes(provider)) throw new Error('REMINDER_PUSH_PROVIDER must be push-test, apns or fcm');
  if (provider === 'push-test' && (!process.env.PUSH_SINK_URL || !process.env.PUSH_SINK_TOKEN)) {
    throw new Error('Missing push-test worker configuration');
  }
  const apns = provider === 'apns' ? new APNsSink({
    teamId: process.env.APNS_TEAM_ID,
    keyId: process.env.APNS_KEY_ID,
    privateKey: loadSecret({value: process.env.APNS_PRIVATE_KEY, file: process.env.APNS_PRIVATE_KEY_FILE, name: 'APNS_PRIVATE_KEY'}),
    bundleId: process.env.APNS_BUNDLE_ID,
    environment: process.env.APNS_ENVIRONMENT || 'production',
    endpoint: process.env.APNS_ENDPOINT
  }) : null;
  const fcm = provider === 'fcm' ? new FCMSink({
    projectId: process.env.FCM_PROJECT_ID,
    clientEmail: process.env.FCM_CLIENT_EMAIL,
    privateKey: loadSecret({value: process.env.FCM_PRIVATE_KEY, file: process.env.FCM_PRIVATE_KEY_FILE, name: 'FCM_PRIVATE_KEY'}),
    endpoint: process.env.FCM_ENDPOINT
  }) : null;
  // The worker claims and sends each batch sequentially; one client covers its
  // complete transaction pipeline, so it cannot open an idle connection pool.
  const pool = new Pool({connectionString:process.env.DATABASE_URL,max:1});
  let stopping=false;
  for(const signal of ['SIGINT','SIGTERM']) process.once(signal,()=>{stopping=true;});
  const worker=new ReminderWorker({pool,sink:{send:async payload=>{
    if(payload.channel==='desktop-inbox')return {accepted:true,channel:'desktop-inbox'};
    if(payload.channel==='apns' && apns) return apns.send(payload);
    if(payload.channel==='fcm' && fcm) return fcm.send(payload);
    if(provider === 'apns') throw new Error(`Unsupported reminder channel: ${payload.channel}`);
    const response=await fetch(process.env.PUSH_SINK_URL,{method:'POST',signal:AbortSignal.timeout(10000),
      headers:{'content-type':'application/json',authorization:`Bearer ${process.env.PUSH_SINK_TOKEN}`,'idempotency-key':payload.idempotencyKey},body:JSON.stringify(payload)});
    if(!response.ok) throw new Error(`Push delivery failed: ${response.status}`);
    return response.json();
  }}});
  try {
    while(!stopping) {
      let result;
      try { result = await worker.runOnce(); }
      catch(error) { console.error('Reminder worker cycle failed',error.code || 'INTERNAL_ERROR'); }
      await new Promise(resolve=>setTimeout(resolve,nextPollDelay(result)));
    }
  } finally {await pool.end();}
}
main().catch(()=>{console.error('Reminder worker startup failed');process.exitCode=1;});
