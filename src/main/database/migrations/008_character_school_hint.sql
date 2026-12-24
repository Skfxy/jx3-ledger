-- 双心法门派只识别到门派、尚未确定具体心法时，记下门派名用于预填门派图标。
-- 与 school（心法权威列）分开：不参与心法统计/筛选，只是展示兜底。
ALTER TABLE characters ADD COLUMN school_hint TEXT;