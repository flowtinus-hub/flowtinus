import type { Database } from '#shared/database/database';
import type { Logger } from '#shared/logging/logger';

const EVERY_MS = 60 * 60 * 1000;

export function startAuditRetention(db: Database, days: number, logger?: Logger, everyMs = EVERY_MS): () => void {
    const removeOld = () =>
        db.query("DELETE FROM audit_events WHERE at < now() - $1::int * interval '1 day'", [days]).catch((error: unknown) => {
            logger?.error('The old audit events were not removed', { error });
        });
    void removeOld();
    const timer = setInterval(() => void removeOld(), everyMs);
    return () => clearInterval(timer);
}
