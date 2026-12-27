const fs = require('node:fs');

function loadSecret({ value, file, name }) {
  if (file) {
    let content;
    try {
      content = fs.readFileSync(file, 'utf8').trim();
    } catch (error) {
      throw new Error(`Unable to read ${name} from secret file`, { cause: error });
    }
    if (!content) throw new Error(`${name} secret file is empty`);
    return content;
  }
  if (!value) throw new Error(`Missing required configuration: ${name} or ${name}_FILE`);
  return value;
}

module.exports = { loadSecret };
