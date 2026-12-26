// Node-only transport. The game supplies the HTTP(S) server and admission
// policy. No HTTP routes, project files or execution commands are exposed.
import {createHash} from 'node:crypto';
import {INPUT_BYTES, MSG_SNAPSHOT} from './protocol.js';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_PENDING = 256 * 1024;
const utf8 = new TextDecoder('utf-8', {fatal:true});

function frameHeader(opcode, size, headers) {
    const index = size < 126 ? 0 : size <= 65535 ? 1 : 2;
    const out = headers[index];
    out[0] = 128 | opcode;
    out[1] = index ? 125 + index : size;
    if (index === 1) out.writeUInt16BE(size, 2);
    if (index === 2) out.writeUInt32BE(size, 6);
    return out;
}

function headers() {
    return [Buffer.alloc(2), Buffer.alloc(4), Buffer.alloc(10)];
}

// A socket may keep Buffer references until its write callback. A single
// in-flight snapshot uses power-of-two chunks for exact variable wire lengths
// without constructing a new view for every delta. Control frames are cold.
function writer(socket) {
    const head = headers(), chunks = [];
    let pending = false;
    function flushed() { pending = false; }
    return (bytes, length, capacity) => {
        if (socket.destroyed || socket.writableEnded) return false;
        if (bytes[3] !== MSG_SNAPSHOT) {
            if (socket.writableLength > MAX_PENDING) {
                socket.destroy();
                return false;
            }
            // Only a cold topology control can change the largest frame size.
            for (let i = chunks.length; (1 << i) <= capacity; i++) chunks.push(Buffer.allocUnsafe(1 << i));
            socket.write(frameHeader(2, length, headers()));
            socket.write(bytes);
            return true;
        }
        if (pending || socket.writableLength > MAX_PENDING) return false;
        pending = true;
        socket.cork();
        socket.write(frameHeader(2, length, head));
        for (let offset = 0; offset < length;) {
            const bit = 31 - Math.clz32(length - offset), count = 1 << bit;
            const chunk = chunks[bit];
            Buffer.prototype.copy.call(bytes, chunk, 0, offset, offset + count);
            offset += count;
            socket.write(chunk, offset === length ? flushed : undefined);
        }
        socket.uncork();
        return true;
    };
}

function openSocket(socket, room, head, clients, onError) {
    const frame = Buffer.alloc(131), message = new Uint8Array(INPUT_BYTES);
    let peer, used = 0, needed = 2, filled = 0, fragmented = false, closing = false;
    let window = performance.now(), frames = 0;
    function cleanup() {
        if (!clients.delete(socket)) return;
        if (peer) room.disconnect(peer.clientGuid);
    }
    function close(code) {
        if (closing) return;
        closing = true;
        const response = Buffer.from([0x88, 2, code >>> 8, code & 255]);
        socket.end(response);
        socket.setTimeout(2000, () => socket.destroy());
        cleanup();
    }
    function dispatch() {
        const fin = !!(frame[0] & 128), opcode = frame[0] & 15, size = frame[1] & 127;
        if (opcode >= 8) {
            if (!fin || opcode > 10) return close(1002);
            if (opcode === 10) return;
            const response = Buffer.allocUnsafe(size + 2);
            response[0] = opcode === 9 ? 0x8a : 0x88;
            response[1] = size;
            for (let i = 0; i < size; i++) response[i+2] = frame[i+6] ^ frame[2+(i&3)];
            if (opcode === 9) {
                socket.write(response);
                return;
            }
            if (size === 1) return close(1002);
            if (size >= 2) {
                const code = response.readUInt16BE(2);
                if (code < 1000 || code > 4999 || (code > 1014 && code < 3000) ||
                    code === 1004 || code === 1005 || code === 1006) return close(1002);
                try { utf8.decode(response.subarray(4)); } catch { return close(1007); }
            }
            closing = true;
            socket.end(response);
            cleanup();
            return;
        }
        if (opcode !== (fragmented ? 0 : 2)) return close(opcode === 1 ? 1003 : 1002);
        if (filled + size > INPUT_BYTES) return close(1009);
        for (let i = 0; i < size; i++) message[filled++] = frame[6+i] ^ frame[2+(i&3)];
        fragmented = !fin;
        if (!fin) return;
        if (filled !== INPUT_BYTES) return close(1002);
        filled = 0;
        try { room.receive(peer.clientGuid, message); }
        catch { close(1008); }
    }
    function read(chunk) {
        const now = performance.now();
        if (now - window >= 1000) { frames = 0; window = now; }
        for (let offset = 0; !closing && offset < chunk.length;) {
            const count = Math.min(needed-used, chunk.length-offset);
            chunk.copy(frame, used, offset, offset+count);
            offset += count;
            used += count;
            if (used !== needed) continue;
            if (needed === 2) {
                if (++frames > room.fixedHz * 4 + 32) return close(1008);
                if (frame[0] & 112 || !(frame[1] & 128)) return close(1002);
                // Only 41-byte inputs and RFC control frames are admitted.
                if ((frame[1] & 127) > 125) return close(1009);
                needed = 6 + (frame[1] & 127);
            } else {
                dispatch();
                used = 0;
                needed = 2;
            }
        }
    }
    clients.add(socket);
    socket.on('error', error => { socket.destroy(); onError(error); });
    socket.once('close', cleanup);
    socket.once('end', () => socket.end());
    socket.setTimeout(30000, () => socket.destroy());
    peer = room.connect(writer(socket), () => socket.destroy());
    socket.on('data', read);
    if (head.length) read(head);
}

export function attachAuthorityWebSocket(http, room, {path = '/play', origin, authorize, onError = console.error} = {}) {
    if (!origin && !authorize) throw Error('Explicit WebSocket origin or admission policy required');
    const clients = new Set();
    function upgrade(request, socket, head) {
        const h = request.headers, key = h['sec-websocket-key'];
        if (request.url !== path || request.method !== 'GET' || h.upgrade?.toLowerCase() !== 'websocket' ||
            !/(^|,)\s*upgrade\s*(,|$)/i.test(h.connection) || h['sec-websocket-version'] !== '13' ||
            typeof key !== 'string' || !/^[A-Za-z0-9+/]{22}==$/.test(key) || (origin && h.origin !== origin) ||
            room.closed || room.players.length >= room.maxClients) {
            socket.on('error', onError);
            socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
            return;
        }
        try {
            if (authorize && authorize(request) !== true) {
                socket.on('error', onError);
            socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
                return;
            }
            const accept = createHash('sha1').update(key + GUID).digest('base64');
            socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n');
            openSocket(socket, room, head, clients, onError);
        } catch (error) {
            socket.destroy();
            onError(error);
        }
    }
    http.on('upgrade', upgrade);
    return function detach() {
        http.off('upgrade', upgrade);
        for (const socket of clients) socket.destroy();
    };
}
