-- ============================================
-- STOCK RADAR - Migration « Synchro Amazon automatique »
-- synchro_amazon : journal des synchros faites par l'extension (une ligne par passage).
-- Sans danger à relancer.
-- ============================================
CREATE TABLE IF NOT EXISTS synchro_amazon (
    id BIGSERIAL PRIMARY KEY,
    user_id UUID DEFAULT auth.uid(),
    resume TEXT DEFAULT '',
    details JSONB DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_synchro_user_date ON synchro_amazon(user_id, created_at DESC);
ALTER TABLE synchro_amazon ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "user_synchro_amazon" ON synchro_amazon;
CREATE POLICY "user_synchro_amazon" ON synchro_amazon
    FOR ALL TO authenticated
    USING (user_id = auth.uid() OR auth.uid() IN (SELECT user_id FROM app_admins))
    WITH CHECK (user_id = auth.uid() OR auth.uid() IN (SELECT user_id FROM app_admins));
