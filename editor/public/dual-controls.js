// Browser-only movement input. No per-frame objects, and no engine/editor dependency.
export function createDualControls(target = window) {
    const pressed = new Uint8Array(4);
    const intent = {moveX:0,moveZ:0,buttons:0,yaw:0,pitch:0};
    function key(event) {
        let index = -1;
        switch(event.code) {
            case 'KeyA': case 'ArrowLeft': index=0; break;
            case 'KeyD': case 'ArrowRight': index=1; break;
            case 'KeyW': case 'ArrowUp': index=2; break;
            case 'KeyS': case 'ArrowDown': index=3; break;
            case 'Space': intent.buttons=event.type==='keydown'?1:0; event.preventDefault(); return;
            default: return;
        }
        pressed[index]=event.type==='keydown'?1:0;
        event.preventDefault();
    }
    function blur(){pressed.fill(0);intent.buttons=0;}
    target.addEventListener('keydown',key);
    target.addEventListener('keyup',key);
    target.addEventListener('blur',blur);
    return {
        read(){intent.moveX=pressed[1]-pressed[0];intent.moveZ=pressed[2]-pressed[3];return intent;},
        dispose(){target.removeEventListener('keydown',key);target.removeEventListener('keyup',key);target.removeEventListener('blur',blur);blur();}
    };
}
