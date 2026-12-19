'use strict';

const http = require('http');
const path = require('path');
const { Server } = require('socket.io');
const { Engine } = require('./engine');
const { createStaticHandler } = require('./static');

// সার্ভার চালু করে; stop() দিয়ে বন্ধ করা যায় (টেস্টেও ব্যবহার হয়)
function start(port) {
  const engine = new Engine();
  const httpServer = http.createServer(createStaticHandler(__dirname, () => engine.stats()));
  const io = new Server(httpServer, {
    maxHttpBufferSize: 16 * 1024, // এক ইভেন্টে সর্বোচ্চ ১৬ কিলোবাইট
    pingInterval: 20000,
    pingTimeout: 20000,
  });

  io.on('connection', (socket) => {
    const conn = { id: socket.id, send: (event, payload) => socket.emit(event, payload) };
    const auth = (socket.handshake && socket.handshake.auth) || {};
    engine.connect(conn, auth.deviceId);

    for (const event of Engine.CLIENT_EVENTS) {
      socket.on(event, (data) => {
        try {
          engine.handle(conn, event, data);
        } catch (err) {
          console.error('handle error:', event, err);
        }
      });
    }
    socket.on('disconnect', () => {
      try {
        engine.disconnect(conn);
      } catch (err) {
        console.error('disconnect error:', err);
      }
    });
  });

  const timer = setInterval(() => {
    try {
      engine.tick();
    } catch (err) {
      console.error('tick error:', err);
    }
  }, 1000);

  httpServer.listen(port);

  return {
    engine,
    httpServer,
    io,
    stop(done) {
      clearInterval(timer);
      io.close(() => done && done());
    },
  };
}

module.exports = { start };

if (require.main === module) {
  const PORT = Number(process.env.PORT) || 3000;
  const app = start(PORT);
  console.log('Bhalolagcena চলছে: http://localhost:' + PORT);
  const shutdown = () => {
    app.stop(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}
