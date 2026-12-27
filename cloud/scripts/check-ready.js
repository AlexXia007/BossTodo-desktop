const port = process.env.PUSH_SINK_DATA_DIR ? 4320 : Number(process.env.PORT || 4317);
fetch(`http://127.0.0.1:${port}/health/ready`, {signal:AbortSignal.timeout(3000)})
  .then(r=>{process.exitCode=r.ok?0:1;}).catch(()=>{process.exitCode=1;});
