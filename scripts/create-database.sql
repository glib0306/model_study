-- Run once as the MySQL root user, after replacing the password.
-- MySQL 5.6 has no CREATE USER IF NOT EXISTS (added in 5.7.6), so run this only on a fresh server.
CREATE DATABASE mars CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE USER 'mars'@'localhost' IDENTIFIED BY 'replace-with-a-strong-password';
CREATE USER 'mars'@'127.0.0.1' IDENTIFIED BY 'replace-with-a-strong-password';
GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, ALTER, INDEX, DROP, REFERENCES ON mars.* TO 'mars'@'localhost';
GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, ALTER, INDEX, DROP, REFERENCES ON mars.* TO 'mars'@'127.0.0.1';
-- The Recovery test on the Backups page restores into this scratch database (MARS_RESTORE_TEST_DB).
-- It is dropped and recreated on each test; the live database is never touched.
GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, ALTER, INDEX, DROP, REFERENCES ON mars_restore_test.* TO 'mars'@'localhost';
GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, ALTER, INDEX, DROP, REFERENCES ON mars_restore_test.* TO 'mars'@'127.0.0.1';
FLUSH PRIVILEGES;
