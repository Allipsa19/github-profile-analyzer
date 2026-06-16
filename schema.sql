-- =====================================================================
-- Database Schema: GitHub Profile Analyzer (MySQL Compatible)
-- =====================================================================

-- 1. Profiles Table: Stores general developer statistics and insights.
CREATE TABLE IF NOT EXISTS `profiles` (
  `id` INT AUTO_INCREMENT PRIMARY KEY,
  `username` VARCHAR(100) NOT NULL UNIQUE,
  `name` VARCHAR(150) NULL,
  `avatar_url` VARCHAR(255) NULL,
  `bio` TEXT NULL,
  `location` VARCHAR(100) NULL,
  `blog` VARCHAR(255) NULL,
  `company` VARCHAR(150) NULL,
  `public_repos` INT UNSIGNED DEFAULT 0,
  `followers` INT UNSIGNED DEFAULT 0,
  `following` INT UNSIGNED DEFAULT 0,
  `total_stars` INT UNSIGNED DEFAULT 0,
  `developer_persona` TEXT NULL, -- Gemini AI-generated developer analysis Report
  `analyzed_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  `created_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  INDEX `idx_username` (`username`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 2. Repositories Table: Stores detailed metadata of the analyzed repositories.
CREATE TABLE IF NOT EXISTS `repositories` (
  `id` INT AUTO_INCREMENT PRIMARY KEY,
  `profile_id` INT NOT NULL,
  `name` VARCHAR(150) NOT NULL,
  `description` TEXT NULL,
  `html_url` VARCHAR(255) NOT NULL,
  `language` VARCHAR(50) NULL,
  `stars` INT UNSIGNED DEFAULT 0,
  `forks` INT UNSIGNED DEFAULT 0,
  `size` INT UNSIGNED DEFAULT 0, -- Size in KB
  `created_at` VARCHAR(50) NULL, -- Creation timestamp from GitHub
  FOREIGN KEY (`profile_id`) REFERENCES `profiles`(`id`) ON DELETE CASCADE,
  INDEX `idx_profile_id` (`profile_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 3. Languages Table: Stores language distribution percentage across repositories.
CREATE TABLE IF NOT EXISTS `languages` (
  `id` INT AUTO_INCREMENT PRIMARY KEY,
  `profile_id` INT NOT NULL,
  `language_name` VARCHAR(50) NOT NULL,
  `percentage` DECIMAL(5,2) NOT NULL, -- e.g., 85.50 for 85.5%
  UNIQUE KEY `uq_profile_language` (`profile_id`, `language_name`),
  FOREIGN KEY (`profile_id`) REFERENCES `profiles`(`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
