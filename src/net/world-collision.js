import {Physics} from '../physics/physics.js';

// Static-world player sweep. Both peers use the same Physics narrow phase,
// including oriented boxes and other authored static colliders. Scratch and
// the query roster are owned by this motor; it is not safe to share between
// concurrent players.
export function createWorldCollision(world, {physics = new Physics(world), radius = .3, height = 1.8} = {}) {
    if (!(radius > 0) || !(height >= 2 * radius)) throw Error('Invalid player collision shape');
    const origin = new Float64Array(3);
    const delta = new Float64Array(3);
    const remaining = new Float64Array(3);
    const collider = {actant:null, layer:1, mask:0xffffffff};
    const shape = {half:new Float64Array([radius, height / 2, radius]), radius};
    let revision = -1;
    return function collide(position, velocity, dt) {
        if (revision !== world.revision) {
            physics.refreshIndex();
            revision = world.revision;
        }
        // The shared motor has already integrated this step. Reconstruct the
        // horizontal displacement from its post-integration velocity; vertical
        // ground/jump logic remains the shared motor's responsibility.
        delta[0] = velocity[0] * dt;
        delta[1] = 0;
        delta[2] = velocity[2] * dt;
        origin[0] = position[0] - delta[0];
        origin[1] = position[1] + height / 2;
        origin[2] = position[2] - delta[2];
        remaining.set(delta);
        for (let pass = 0; pass < 3; pass++) {
            if (Math.abs(remaining[0]) + Math.abs(remaining[2]) < 1e-9) break;
            const hit = physics.sweepBody(collider, shape, origin, remaining, physics.bestSweep);
            if (!hit) {
                origin[0] += remaining[0];
                origin[2] += remaining[2];
                break;
            }
            const fraction = Math.max(0, Math.min(1, hit.fraction));
            origin[0] += remaining[0] * fraction;
            origin[2] += remaining[2] * fraction;
            const nx = hit.normal[0], nz = hit.normal[2];
            remaining[0] *= 1 - fraction;
            remaining[2] *= 1 - fraction;
            const into = remaining[0] * nx + remaining[2] * nz;
            if (into < 0) {
                remaining[0] -= into * nx;
                remaining[2] -= into * nz;
                const velocityInto = velocity[0] * nx + velocity[2] * nz;
                if (velocityInto < 0) {
                    velocity[0] -= velocityInto * nx;
                    velocity[2] -= velocityInto * nz;
                }
            } else break;
        }
        position[0] = Math.fround(origin[0]);
        position[2] = Math.fround(origin[2]);
    };
}
