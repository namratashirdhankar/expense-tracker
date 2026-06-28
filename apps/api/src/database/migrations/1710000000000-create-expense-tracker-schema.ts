import { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateExpenseTrackerSchema1710000000000 implements MigrationInterface {
  name = 'CreateExpenseTrackerSchema1710000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`CREATE EXTENSION IF NOT EXISTS "uuid-ossp"`);

    await queryRunner.query(`
      CREATE TABLE users (
        id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
        name varchar(120) NOT NULL,
        email varchar(255) NOT NULL,
        password_hash varchar(255) NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT users_email_unique UNIQUE (email)
      )
    `);

    await queryRunner.query(`
      CREATE TABLE categories (
        id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
        user_id uuid NOT NULL,
        name varchar(100) NOT NULL,
        archived boolean NOT NULL DEFAULT false,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT categories_user_fk FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
        CONSTRAINT categories_user_name_unique UNIQUE (user_id, name)
      )
    `);

    await queryRunner.query(`
      CREATE TABLE tags (
        id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
        user_id uuid NOT NULL,
        name varchar(100) NOT NULL,
        limit_amount numeric(12,2),
        archived boolean NOT NULL DEFAULT false,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT tags_user_fk FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
        CONSTRAINT tags_user_name_unique UNIQUE (user_id, name),
        CONSTRAINT tags_limit_amount_non_negative CHECK (limit_amount IS NULL OR limit_amount >= 0)
      )
    `);

    await queryRunner.query(`
      CREATE TABLE sources (
        id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
        user_id uuid NOT NULL,
        name varchar(100) NOT NULL,
        archived boolean NOT NULL DEFAULT false,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT sources_user_fk FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
        CONSTRAINT sources_user_name_unique UNIQUE (user_id, name)
      )
    `);

    await queryRunner.query(`
      CREATE TABLE expenses (
        id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
        user_id uuid NOT NULL,
        expense_date date NOT NULL,
        amount numeric(12,2) NOT NULL,
        category_id uuid NOT NULL,
        tag_id uuid,
        source_id uuid NOT NULL,
        notes text,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT expenses_user_fk FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
        CONSTRAINT expenses_category_fk FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE RESTRICT,
        CONSTRAINT expenses_tag_fk FOREIGN KEY (tag_id) REFERENCES tags(id) ON DELETE SET NULL,
        CONSTRAINT expenses_source_fk FOREIGN KEY (source_id) REFERENCES sources(id) ON DELETE RESTRICT,
        CONSTRAINT expenses_amount_positive CHECK (amount > 0)
      )
    `);

    await queryRunner.query(`
      CREATE TABLE reminder_preferences (
        id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
        user_id uuid NOT NULL,
        enabled boolean NOT NULL DEFAULT false,
        daily_time time NOT NULL DEFAULT '20:00',
        timezone varchar(80) NOT NULL DEFAULT 'UTC',
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT reminder_preferences_user_fk FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
        CONSTRAINT reminder_preferences_user_unique UNIQUE (user_id)
      )
    `);

    await queryRunner.query(`CREATE INDEX expenses_user_date_idx ON expenses (user_id, expense_date)`);
    await queryRunner.query(`CREATE INDEX expenses_user_category_idx ON expenses (user_id, category_id)`);
    await queryRunner.query(`CREATE INDEX expenses_user_tag_idx ON expenses (user_id, tag_id)`);
    await queryRunner.query(`CREATE INDEX expenses_user_source_idx ON expenses (user_id, source_id)`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS expenses_user_source_idx`);
    await queryRunner.query(`DROP INDEX IF EXISTS expenses_user_tag_idx`);
    await queryRunner.query(`DROP INDEX IF EXISTS expenses_user_category_idx`);
    await queryRunner.query(`DROP INDEX IF EXISTS expenses_user_date_idx`);
    await queryRunner.query(`DROP TABLE IF EXISTS reminder_preferences`);
    await queryRunner.query(`DROP TABLE IF EXISTS expenses`);
    await queryRunner.query(`DROP TABLE IF EXISTS sources`);
    await queryRunner.query(`DROP TABLE IF EXISTS tags`);
    await queryRunner.query(`DROP TABLE IF EXISTS categories`);
    await queryRunner.query(`DROP TABLE IF EXISTS users`);
  }
}
