import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  OneToMany,
  PrimaryGeneratedColumn,
  Unique,
  UpdateDateColumn,
} from 'typeorm';

@Entity('users')
@Unique('users_email_unique', ['email'])
export class User {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ length: 120 })
  name!: string;

  @Column({ length: 255 })
  email!: string;

  @Column({ name: 'password_hash', length: 255 })
  passwordHash!: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;

  @OneToMany(() => Category, (category) => category.user)
  categories!: Category[];

  @OneToMany(() => Tag, (tag) => tag.user)
  tags!: Tag[];

  @OneToMany(() => Source, (source) => source.user)
  sources!: Source[];

  @OneToMany(() => Expense, (expense) => expense.user)
  expenses!: Expense[];
}

abstract class UserOwnedEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'user_id', type: 'uuid' })
  userId!: string;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'user_id' })
  user!: User;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

@Entity('categories')
@Unique('categories_user_name_unique', ['userId', 'name'])
export class Category extends UserOwnedEntity {
  @Column({ length: 100 })
  name!: string;

  @Column({ default: false })
  archived!: boolean;
}

@Entity('tags')
@Unique('tags_user_name_unique', ['userId', 'name'])
export class Tag extends UserOwnedEntity {
  @Column({ length: 100 })
  name!: string;

  @Column({ name: 'limit_amount', type: 'numeric', precision: 12, scale: 2, nullable: true })
  limitAmount!: string | null;

  @Column({ default: false })
  archived!: boolean;
}

@Entity('sources')
@Unique('sources_user_name_unique', ['userId', 'name'])
export class Source extends UserOwnedEntity {
  @Column({ length: 100 })
  name!: string;

  @Column({ default: false })
  archived!: boolean;
}

@Entity('expenses')
@Index('expenses_user_date_idx', ['userId', 'expenseDate'])
@Index('expenses_user_category_idx', ['userId', 'categoryId'])
@Index('expenses_user_tag_idx', ['userId', 'tagId'])
@Index('expenses_user_source_idx', ['userId', 'sourceId'])
export class Expense extends UserOwnedEntity {
  @Column({ name: 'expense_date', type: 'date' })
  expenseDate!: string;

  @Column({ type: 'numeric', precision: 12, scale: 2 })
  amount!: string;

  @Column({ name: 'category_id', type: 'uuid' })
  categoryId!: string;

  @ManyToOne(() => Category, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'category_id' })
  category!: Category;

  @Column({ name: 'tag_id', type: 'uuid', nullable: true })
  tagId!: string | null;

  @ManyToOne(() => Tag, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'tag_id' })
  tag!: Tag | null;

  @Column({ name: 'source_id', type: 'uuid' })
  sourceId!: string;

  @ManyToOne(() => Source, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'source_id' })
  source!: Source;

  @Column({ type: 'text', nullable: true })
  notes!: string | null;
}

@Entity('reminder_preferences')
@Unique('reminder_preferences_user_unique', ['userId'])
export class ReminderPreference extends UserOwnedEntity {
  @Column({ default: false })
  enabled!: boolean;

  @Column({ name: 'daily_time', type: 'time', default: '20:00' })
  dailyTime!: string;

  @Column({ length: 80, default: 'UTC' })
  timezone!: string;
}

export const databaseEntities = [User, Category, Tag, Source, Expense, ReminderPreference];
