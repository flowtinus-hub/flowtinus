# Transactions and locks in the server

What the code of `flowtinus.server` relies on and no type or most tests show. The api and several supervisors work on one Postgres at READ COMMITTED.

## A failure that is returned commits

`db.transaction` rolls back only when its work throws. A use case that writes and then returns `fail(...)` keeps what it wrote. Check first and write after; when the refusal can only come later, throw `UseCaseFailure`, which rolls back and still answers as an expected error.

`db.transaction` inside a transaction joins it, with no savepoint: a throw in the inner one, even if caught, leaves the outer one unusable on Postgres.

## The user's row is locked first

Anything that changes what a user can do, or acts on it, locks the row in `users` before their sessions, links, passwords, identities or tokens. The same order everywhere is what avoids a deadlock.

- `lockSessionUser`: a change made from a session. It also says whether the session still exists.
- `staysActive`: something made for a user (a session, a token) that a deactivation must then find and revoke.
- `asServerAdmin` / `onUser`: a change by a server admin. It locks every server admin and the target, in the order of their ids, so the last server admin cannot be lost to two changes at once.
- `endSessions` locks nothing itself: its caller holds the user's row.

## Read again after the wait

A statement that waited for a lock may still see, in the other tables, the rows from before the wait. After taking the lock, read what the decision rests on in a **new statement**: whether the password is still the one proved, the identity still linked, the session still open.

## Work that may run twice

`transactionAgainIfBeaten`, and so `asServerAdmin`, runs its work again after a unique violation. Keep everything the work changes inside the transaction: a counter, a request or a log line outside it happens twice.

## Emails are compared by the database

Postgres `lower()` and JavaScript `toLowerCase()` differ (`İ`). Compute the key of an email with the database's `lower()`, or two parts of the server take one email for two.

## Testing a race

The in-memory database of the tests (PGlite) runs one transaction at a time, so a race passes there whatever the code does. Test it on Postgres, in `tests/containers`, and see the test fail without the lock.
