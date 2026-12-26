// The same fixed-step player motor runs on both peers and on replay. No
// gameplay callbacks or one-shot script effects are repeated during rewind.
export function movePlayer(position, velocity, input, dt, speed) {
    const x = input.moveX, z = input.moveZ;
    const scale = speed / Math.max(1, Math.sqrt(x*x + z*z));
    velocity[0] = x * scale;
    velocity[2] = z * scale;
    if (input.jump && position[1] <= 0) velocity[1] = 5;
    velocity[1] -= 9.81 * dt;
    position[0] += velocity[0] * dt;
    position[1] += velocity[1] * dt;
    position[2] += velocity[2] * dt;
    if (position[1] <= 0) {
        position[1] = 0;
        velocity[1] = 0;
    }
}

function slot() {
    return {sequenceId:0, dt:0, moveX:0, moveZ:0, jump:false, yaw:0, pitch:0, buttons:0,
        predictedPos:new Float64Array(3), predictedVel:new Float32Array(3)};
}

export class PredictionBuffer {
    constructor({capacity = 128, tolerance = .02, speed = 4, movement = movePlayer, collision = null} = {}) {
        if (!Number.isInteger(capacity) || capacity < 2 || capacity > 1024 ||
            !Number.isFinite(tolerance) || tolerance < 0 || !Number.isFinite(speed) || speed < 0 ||
            typeof movement !== 'function' || (collision !== null && typeof collision !== 'function')) throw Error('Invalid prediction options');
        this.slots = Array.from({length:capacity}, slot);
        this.position = new Float64Array(3);
        this.velocity = new Float32Array(3);
        this.visualErrorOffset = new Float64Array(3);
        this.confirmed = slot();
        this.movement = movement;
        this.collision = collision;
        this.speed = speed;
        this.tolerance = tolerance;
        this.head = this.count = this.sequenceId = this.corrections = 0;
        this.lastReconciliationError = NaN;
    }
    get full() { return this.count === this.slots.length; }
    simulate(entry) {
        this.movement(this.position, this.velocity, entry, entry.dt, this.speed);
        // The same pure static-geometry collision function is called on initial
        // prediction and on every rewind/replay. It must not mutate the world.
        if (this.collision) this.collision(this.position, this.velocity, entry.dt);
        entry.predictedPos.set(this.position);
        entry.predictedVel.set(this.velocity);
    }
    predict(input, dt) {
        // Never overwrite an unacknowledged correction point or extrapolate
        // indefinitely when the server is unreachable.
        if (this.full) return false;
        if (input.sequenceId !== ((this.sequenceId + 1) >>> 0) || !Number.isFinite(dt) || dt <= 0) throw Error('Invalid prediction order');
        const entry = this.slots[(this.head + this.count) % this.slots.length];
        entry.sequenceId = this.sequenceId = input.sequenceId;
        entry.dt = dt;
        entry.moveX = Math.fround(input.moveX);
        entry.moveZ = Math.fround(input.moveZ);
        entry.buttons = input.buttons;
        entry.jump = !!(input.buttons & 1);
        entry.yaw = Math.fround(input.yaw);
        entry.pitch = Math.fround(input.pitch);
        this.simulate(entry);
        this.count++;
        return true;
    }
    reconcile(ack, position, velocity, posOffset = 0, velOffset = 0) {
        const advance = (ack - this.confirmed.sequenceId) | 0;
        if (advance < 0) return false;
        if (advance > this.count) throw Error('Unsent input acknowledgement');
        const match = advance ? this.slots[(this.head + advance - 1) % this.slots.length] : this.confirmed;
        let distance2 = 0, velocityChanged = false;
        for (let i = 0; i < 3; i++) {
            const p = position[posOffset + i], v = velocity[velOffset + i];
            if (!Number.isFinite(p) || !Number.isFinite(v)) throw Error('Invalid player state');
            const error = p - match.predictedPos[i];
            distance2 += error * error;
            if (Math.abs(v - match.predictedVel[i]) > 1e-5) velocityChanged = true;
        }
        this.lastReconciliationError = Math.sqrt(distance2);
        this.head = (this.head + advance) % this.slots.length;
        this.count -= advance;
        this.confirmed.sequenceId = ack;
        const correct = distance2 > this.tolerance * this.tolerance || velocityChanged;
        for (let i = 0; i < 3; i++) {
            this.confirmed.predictedPos[i] = position[posOffset + i];
            this.confirmed.predictedVel[i] = velocity[velOffset + i];
            if (correct) this.visualErrorOffset[i] += this.position[i];
        }
        if (!correct) return false;
        this.position.set(this.confirmed.predictedPos);
        this.velocity.set(this.confirmed.predictedVel);
        for (let i = 0; i < this.count; i++) this.simulate(this.slots[(this.head + i) % this.slots.length]);
        for (let i = 0; i < 3; i++) this.visualErrorOffset[i] -= this.position[i];
        this.corrections++;
        return true;
    }
    decay(dt) {
        const decay = Math.exp(-16 * dt);
        for (let i = 0; i < 3; i++) this.visualErrorOffset[i] *= decay;
    }
}
