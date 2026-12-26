// Lossless comparison of packed Float32 bits, including signed zero. The
// transferable Worker API and the network's reusable storage share one codec.
const blockWords = 32;
export const deltaEligible = bytes => bytes >= 512 && bytes <= 2*1024*1024 && bytes%4 === 0;
const blockCount = words => Math.ceil(words / blockWords);
const maskWords = blocks => Math.ceil(blocks / 32);

function markChanges(previous, current, mask, words) {
    mask.fill(0, 0, words);
    let size = words;
    for (let start = 0, block = 0; start < current.length; start += blockWords, block++) {
        const end = Math.min(start + blockWords, current.length);
        for (let i = start; i < end; i++) {
            if (previous[i] === current[i]) continue;
            mask[block >>> 5] |= 1 << (block & 31);
            size += end - start;
            if (size >= current.length * .875) return 0;
            break;
        }
    }
    return size;
}

// Direction is fixed for a complete transfer. With neither array supplied,
// count and validate the full payload before touching the acknowledged base.
function transfer(mask, words, length, packed, unpacked, encode) {
    let offset = words;
    for (let word = 0; word < words; word++) {
        for (let bits = mask[word]; bits; bits &= bits - 1) {
            const block = word * 32 + 31 - Math.clz32(bits & -bits);
            const start = block * blockWords, end = Math.min(start + blockWords, length);
            if (!packed) offset += end - start;
            else if (encode) {
                for (let i = start; i < end; i++) packed[offset++] = unpacked[i];
            } else {
                for (let i = start; i < end; i++) unpacked[i] = packed[offset++];
            }
        }
    }
    return offset;
}

function canEncode(previousLength, currentLength, byteLength) {
    return previousLength === currentLength && deltaEligible(byteLength);
}

export function encodeSnapshotDeltaInto(previous, current, output) {
    if (!canEncode(previous.length, current.length, current.byteLength)) return 0;
    if (output.length < current.length) throw Error('Insufficient delta capacity');
    const words = maskWords(blockCount(current.length));
    if (!markChanges(previous, current, output, words)) return 0;
    return transfer(output, words, current.length, output, current, true);
}

export function encodeSnapshotDelta(previous, current) {
    if (!canEncode(previous.byteLength, current.byteLength, current.byteLength)) return null;
    const a = new Uint32Array(previous), b = new Uint32Array(current);
    const mask = new Uint32Array(maskWords(blockCount(b.length)));
    const size = markChanges(a, b, mask, mask.length);
    if (!size) return null;
    const output = new Uint32Array(size);
    output.set(mask);
    transfer(mask, mask.length, b.length, output, b, true);
    return output.buffer;
}

function applyDelta(values, delta, length) {
    if (!deltaEligible(values.byteLength) || !Number.isInteger(length) || length > delta.length || length >= values.length) {
        throw Error('Invalid snapshot delta size');
    }
    const blocks = blockCount(values.length);
    const words = maskWords(blocks);
    if (length < words || (blocks % 32 && delta[words - 1] >>> (blocks % 32))) {
        throw Error('Invalid snapshot delta bitmap');
    }
    // Validate the entire payload before modifying the acknowledged snapshot.
    if (transfer(delta, words, values.length) !== length) {
        throw Error('Invalid snapshot delta payload');
    }
    transfer(delta, words, values.length, delta, values, false);
}

export function applySnapshotDeltaWords(values, delta, length) {
    applyDelta(values, delta, length);
}

export function applySnapshotDelta(base, payload) {
    if (!(base instanceof ArrayBuffer) || !(payload instanceof ArrayBuffer) || payload.byteLength % 4 !== 0) {
        throw Error('Invalid snapshot delta size');
    }
    applyDelta(new Uint32Array(base), new Uint32Array(payload), payload.byteLength / 4);
    return base;
}
