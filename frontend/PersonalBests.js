const STORAGE_KEY = 'typerMaster_formatBests_v1';
const accountRecords = new Map();

// Browser-local only. Accounts and guest practice must never share a record.
export function recordPersonalBest(storage, owner, format, value, unit = '') {
    if (!Number.isFinite(value) || value <= 0) return '';
    // Account identifiers are deliberately not written to localStorage.
    if (owner !== 'guest') {
        const key = JSON.stringify([owner, ...format]);
        const previous = accountRecords.get(key) || 0;
        if (value > previous) {
            accountRecords.delete(key);
            accountRecords.set(key, value);
            if (accountRecords.size > 80) accountRecords.delete(accountRecords.keys().next().value);
        }
        return bestLabel(value, previous, unit, 'this session');
    }
    const key = JSON.stringify(format);
    try {
        const parsed = JSON.parse(storage.getItem(STORAGE_KEY) || '{}');
        const records = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
        const previous = Number.isFinite(records[key]) && records[key] > 0 ? records[key] : 0;
        const changed = value > previous;
        if (changed) {
            delete records[key];
            records[key] = value;
            storage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(Object.entries(records).slice(-80))));
        }
        return bestLabel(value, previous, unit, 'on this device');
    } catch {
        return ''; // Blocked or damaged storage must not interrupt a run or retry.
    }
}

function bestLabel(value, previous, unit, scope) {
    return `${value > previous ? 'New personal best' : 'Personal best'} for this format ${scope}: ${Math.max(value, previous).toLocaleString()}${unit}`;
}