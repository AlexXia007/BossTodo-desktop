const INSTALL_STATE = Symbol.for('bosstodo.safeProcessLoggingInstalled');

function isBrokenPipeError(error) {
  if (!error) {
    return false;
  }

  const code = error.code || error.errno;
  const message = String(error.message || '');
  return code === 'EPIPE' || code === 'ERR_STREAM_DESTROYED' || /broken pipe|EPIPE/i.test(message);
}

function installSafeProcessLogging(options = {}) {
  const consoleObject = options.consoleObject || console;
  const stdout = Object.prototype.hasOwnProperty.call(options, 'stdout') ? options.stdout : process.stdout;
  const stderr = Object.prototype.hasOwnProperty.call(options, 'stderr') ? options.stderr : process.stderr;

  if (consoleObject[INSTALL_STATE]) {
    return consoleObject[INSTALL_STATE];
  }

  const originals = {};
  const methods = ['log', 'info', 'warn', 'error', 'debug'];

  methods.forEach((method) => {
    if (typeof consoleObject[method] !== 'function') {
      return;
    }

    const original = consoleObject[method].bind(consoleObject);
    originals[method] = original;

    consoleObject[method] = (...args) => {
      try {
        return original(...args);
      } catch (error) {
        if (isBrokenPipeError(error)) {
          return undefined;
        }
        throw error;
      }
    };
  });

  const handleStreamError = (error) => {
    if (isBrokenPipeError(error)) {
      return;
    }

    setImmediate(() => {
      throw error;
    });
  };

  [stdout, stderr].forEach((stream) => {
    if (stream && typeof stream.on === 'function') {
      stream.on('error', handleStreamError);
    }
  });

  const state = {
    originals,
    handleStreamError
  };

  Object.defineProperty(consoleObject, INSTALL_STATE, {
    value: state,
    configurable: true
  });

  return state;
}

module.exports = {
  installSafeProcessLogging,
  isBrokenPipeError
};
