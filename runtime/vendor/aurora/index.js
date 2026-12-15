// The parts of Aurora.js 0.4.9 (https://github.com/audiocogs/aurora.js) that aac.js builds on: its base classes for
// decoders and demuxers and the streams they read. The players, sources and devices aren't here.
module.exports = {
  Base: require('./base'),
  Buffer: require('./buffer'),
  BufferList: require('./bufferlist'),
  Stream: require('./stream'),
  Bitstream: require('./bitstream'),
  UnderflowError: require('./underflow'),
  EventEmitter: require('./events'),
  Decoder: require('./decoder'),
  Demuxer: require('./demuxer')
};
