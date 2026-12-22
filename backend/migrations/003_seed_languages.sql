-- MLR-001: the five languages from SRS section 4. Administrators can add more from the UI.
INSERT IGNORE INTO languages (code, name, native_name, script, is_enabled, config_json, created_at, updated_at) VALUES
  ('en', 'English', 'English', 'Latin', 1, '{"tokenizer":"word","normalization":"NFKC"}', UTC_TIMESTAMP(), UTC_TIMESTAMP()),
  ('zh-CN', 'Chinese (Simplified)', '简体中文', 'Han (Simplified)', 1, '{"tokenizer":"bigram","normalization":"NFKC"}', UTC_TIMESTAMP(), UTC_TIMESTAMP()),
  ('zh-TW', 'Chinese (Traditional)', '繁體中文', 'Han (Traditional)', 1, '{"tokenizer":"bigram","normalization":"NFKC"}', UTC_TIMESTAMP(), UTC_TIMESTAMP()),
  ('ko', 'Korean', '한국어', 'Hangul', 1, '{"tokenizer":"word","normalization":"NFKC"}', UTC_TIMESTAMP(), UTC_TIMESTAMP()),
  ('ru', 'Russian', 'Русский', 'Cyrillic', 1, '{"tokenizer":"word","normalization":"NFKC"}', UTC_TIMESTAMP(), UTC_TIMESTAMP());
