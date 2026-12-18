-- A seller may condition release of financials without refusing them.
-- Vocabulary only. Existing filings and site stages stay unchanged.
INSERT INTO tag_vocab (family, code, label, tone, help, owning_role)
VALUES ('package', 'seller_gated', 'Gated by seller', 'brass',
        'The seller requires a condition to be met before releasing financials.', 'muse')
ON CONFLICT (family, code) DO NOTHING;
