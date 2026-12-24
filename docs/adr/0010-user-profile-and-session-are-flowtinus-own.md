# The user, the profile and the session are Flowtinus's own; an identity provider only proves who a person is

Recorded with authentication (#132). A person signs in with a password or through an identity provider, and later through SAML. Three responsibilities stay apart, even when one vendor offers all of them:

- **Authentication** proves who the person is. It is done by one adapter per protocol (`password` and `oidc`, with room for `saml`), which answers with a refusal or a normalized proof of identity: who it is (the user for a password, the issuer and its subject for a provider) and, where they apply, the email, whether it is verified, a first name to start from and when the person authenticated. It never decides who gets in: linking, provisioning and reauthentication are Flowtinus's rules, applied to the proof. Auth0, Clerk, Keycloak or a Better Auth server are configurations of the OIDC adapter.
- **The profile** (name, email, avatar, handle) is Flowtinus's. A provider fills in the first values and never overwrites them. Its operations are Flowtinus's own and do not go through the authentication adapters.
- **The session** is Flowtinus's, revocable in its database, with the same expiry, sign-out and deactivation whatever way the user signed in.

Every relation in the product points to the user's internal UUID, never to an external identity or an email.

A vendor's management API (changing a profile in Auth0, for one) is not part of a sign-in protocol: it needs credentials of its own, differs per vendor and is not needed to sign in. If Flowtinus ever writes a profile back, that is a second kind of adapter, per vendor, behind the profile's operations. It is not built now.

## Considered options

- **Better Auth embedded in the server**: ready flows, but it brings its own users and sessions, the two things that must be ours and the same under every sign-in method.
- **An adapter per vendor**: the vendors speak OIDC, so each adapter would repeat the same protocol, and a new vendor would need code instead of configuration.
- **The provider's session as ours**: no session table, but expiry, sign-out and deactivation would change with the provider, and a password would need another mechanism.

## Consequences

- Disabling a person only at the provider does not end the session they already have in Flowtinus: they are deactivated here too.
- Signing out of Flowtinus does not sign out of the provider.
- The protocols and the password hashing come from established libraries (`openid-client`, Bun's Argon2id); the sessions, invitations and one-time links are code of ours to keep safe.
