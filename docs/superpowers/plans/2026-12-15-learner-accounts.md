# Google accounts and Markdown memory implementation

- [x] Add Google OAuth/PKCE, verified bearer identity, callback handling, and sign-out.
- [x] Add one per-account Korean Markdown file with atomic replacement and queued updates.
- [x] Let Jiwon read the file during planning/coaching and edit it from validated lesson facts.
- [x] Preserve spoken versus written practice and safe save retries in the existing lesson flow.
- [x] Show the file as a simple notebook on My learning using the existing cream/coral design.
- [x] Test file persistence, identity isolation, concurrent edits, failed writes, provider contracts, and the real client PKCE exchange against a simulated auth service.
- [x] Verify the production build and document the Supabase/Google setup.

The local browser tool failed to start with Windows sandbox error 1920, so visual browser verification and live Google-provider sign-in remain unverified. Automated coverage exercises the real Supabase client, callback exchange, authorized notes request, and sign-out with a local simulated provider. No cloud accounts, databases, or OAuth clients have been provisioned.