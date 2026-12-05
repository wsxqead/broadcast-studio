// Level meter: dB value mapped to a -60..0 dB scale.
const MIN_DB = -60;

export function dbToFraction(db: number): number {
  if (!Number.isFinite(db) || db <= MIN_DB) return 0;
  if (db >= 0) return 1;
  return (db - MIN_DB) / -MIN_DB;
}

export function Meter({ magnitudeDb, peakDb, label }: { magnitudeDb: number; peakDb: number; label: string }) {
  const fill = dbToFraction(magnitudeDb) * 100;
  const peak = dbToFraction(peakDb) * 100;
  const level = peakDb > -6 ? ' ui-meter__fill--high' : peakDb > -18 ? ' ui-meter__fill--mid' : '';
  return (
    <div
      className="ui-meter"
      role="meter"
      aria-label={label}
      aria-valuemin={MIN_DB}
      aria-valuemax={0}
      aria-valuenow={Math.round(Math.max(MIN_DB, magnitudeDb))}
    >
      <div className={`ui-meter__fill${level}`} style={{ width: `${fill}%` }} />
      {peak > 0 && <div className="ui-meter__peak" style={{ left: `calc(${peak}% - 2px)` }} />}
    </div>
  );
}
