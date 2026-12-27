-- A private server-managed Markdown notebook per verified Supabase user.
-- No browser Storage policies are needed. Verba uses the server-only secret key.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('verba-learning', 'verba-learning', false, 64000, array['text/markdown'])
on conflict (id) do nothing;

do $$
begin
  if not exists (select 1 from storage.buckets where id = 'verba-learning' and public = false) then
    raise exception 'verba-learning must be a private bucket';
  end if;
end $$;

-- A restrictive policy overrides any broad pre-existing browser storage policy.
-- The server-only service_role bypasses RLS; learners access their own notebook via Verba's verified API.
drop policy if exists verba_learning_server_only on storage.objects;
create policy verba_learning_server_only on storage.objects as restrictive for all to anon, authenticated
using (bucket_id <> 'verba-learning') with check (bucket_id <> 'verba-learning');
