// Shared presentation for Play and physical audit; updated only on a timer.
export function renderDualTelemetry(element, session, protectedScripts, clients = 0) {
    const rtt = Number.isFinite(session.rttMs) ? session.rttMs.toFixed(1) : '—';
    const error = Number.isFinite(session.lastReconciliationError) ? session.lastReconciliationError.toFixed(4) : '—';
    const value = `Dual-Authority · Cliente · Tick ${session.serverTick} · Clientes ${clients} · RTT ${rtt} ms · Reconciliación ${error} m · Server protegidos ${protectedScripts}`;
    if(element.textContent!==value)element.textContent=value;
    return Number.isFinite(session.rttMs) && Number.isFinite(session.lastReconciliationError);
}
