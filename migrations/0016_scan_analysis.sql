-- Scan analysis (0.2.1): an AI read of each scan report as a whole (codes together, freeze frame, readiness, what
-- changed since the last scan), run in the background, plus the one deep-research job queued for the scan.
ALTER TABLE scans ADD COLUMN analysis TEXT;                -- JSON, see src/scan-analysis.js validateAnalysis()
ALTER TABLE scans ADD COLUMN analyzed_at INTEGER;
ALTER TABLE scans ADD COLUMN research_job_id TEXT;         -- research_jobs.id queued for this scan, if any
ALTER TABLE scans ADD COLUMN analysis_status TEXT;         -- queued | running | done | failed (NULL: never asked)
ALTER TABLE scans ADD COLUMN analysis_error TEXT;
ALTER TABLE scans ADD COLUMN analysis_started INTEGER;
ALTER TABLE scans ADD COLUMN analysis_attempts INTEGER NOT NULL DEFAULT 0;   -- a run cut off mid-analysis is retried at most 3 times
