// Daily counts in one Durable Object, so two requests can't both take the last try.
import { DurableObject } from 'cloudflare:workers';

export class Counter extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec('CREATE TABLE IF NOT EXISTS uses (day TEXT, who TEXT, n INTEGER, PRIMARY KEY (day, who))');
  }

  today() {
    return new Date().toISOString().slice(0, 10);
  }

  count(who) {
    return this.sql.exec('SELECT n FROM uses WHERE day = ? AND who = ?', this.today(), who).toArray()[0]?.n ?? 0;
  }

  add(who, by) {
    this.sql.exec(
      'INSERT INTO uses VALUES (?, ?, MAX(0, ?)) ON CONFLICT DO UPDATE SET n = MAX(0, n + ?)',
      this.today(), who, by, by);
  }

  take(visitor, perVisitor, total) {
    // Yesterday's addresses are deleted as soon as they're no longer needed.
    this.sql.exec('DELETE FROM uses WHERE day <> ?', this.today());
    if (this.count(visitor) >= perVisitor) return 'visitor';
    if (this.count('*') >= total) return 'total';
    this.add(visitor, 1);
    this.add('*', 1);
    return 'ok';
  }

  giveBack(visitor) {
    this.add(visitor, -1);
    this.add('*', -1);
  }
}
