const { modelClient } = require('./lib/secretary-model-client');
const model = modelClient();
model.models().then(ids=>{
  console.log(JSON.stringify({requested:model.model,available:ids.filter(id=>/5\.6|terra|gpt-6/.test(id))},null,2));
}).catch(error=>{console.error(error.message);process.exitCode=1;});
