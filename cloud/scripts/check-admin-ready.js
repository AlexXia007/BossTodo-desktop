const port=Number(process.env.ADMIN_PORT||4321);
fetch(`http://127.0.0.1:${port}/health/ready`,{signal:AbortSignal.timeout(3000)})
  .then(async response=>{const result=await response.json();process.exitCode=response.ok&&result.ok?0:1;})
  .catch(()=>{process.exitCode=1;});
