// Stage only. Both listeners stay inside the app's network namespace or private socket mount.
import net from 'node:net';
function bridge(listen, target) {
  net.createServer(socket => {
    const peer = net.connect(target);
    for (const connection of [socket, peer]) {
      connection.on('error', () => connection.destroy());
      connection.on('close', () => { peer.destroy(); socket.destroy(); });
    }
    socket.pipe(peer).pipe(socket);
  }).listen(listen).unref();
}
bridge({host:'127.0.0.1', port:11434}, '/run/rc/inference.sock');
bridge('/run/web/app.sock', {host:'127.0.0.1', port:3001});
