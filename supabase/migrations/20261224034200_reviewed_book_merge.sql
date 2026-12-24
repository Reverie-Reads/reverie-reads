begin;

-- One private undo per surviving book. Clients cannot write or read saved row images.
create table public.book_merge_receipts (
  owner_id uuid not null references auth.users on delete cascade,
  survivor_id uuid primary key references public.books on delete cascade,
  other_id uuid not null,
  receipt_id uuid not null default gen_random_uuid(),
  before_rows jsonb not null,
  after_rows jsonb not null
);
alter table public.book_merge_receipts enable row level security;
revoke all on public.book_merge_receipts from public, anon, authenticated, service_role;

-- The original book data is retained in a private undo receipt. Removing this duplicate
-- must not publish metadata or stamp the shared catalog. Only this uncommitted, server-created
-- marker suppresses preservation. Ordinary personal removals and account deletion keep it.
create or replace function public.preserve_personal_book_before_delete()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if not exists(select from public.book_merge_receipts where owner_id=old.owner_id
                and other_id=old.id and after_rows='null'::jsonb) then
    perform public.preserve_personal_book_objective_metadata(old.id);
  end if;
  return old;
end;
$$;
revoke all on function public.preserve_personal_book_before_delete() from public,anon,authenticated,service_role;

-- Lock child rows as well as parents. Concurrent FK inserts wait on the parent FOR UPDATE.
-- Journal only supported private edges. A new FK with real rows fails closed.
create function public.book_merge_state(p_ids uuid[], p_owner uuid) returns jsonb
language plpgsql set search_path='' as $$
declare
  edge record;
  captured jsonb;
  linked boolean;
  result jsonb;
begin
  select coalesce(jsonb_agg(to_jsonb(b) order by b.id),'[]') into captured from
    (select * from public.books where id=any(p_ids) and owner_id=p_owner order by id for update) b;
  result := jsonb_build_object('books',captured);
  for edge in select n.nspname, c.relname, a.attname
    from pg_catalog.pg_constraint fk join pg_catalog.pg_class c on c.oid=fk.conrelid
    join pg_catalog.pg_namespace n on n.oid=c.relnamespace
    join pg_catalog.pg_attribute a on a.attrelid=c.oid and a.attnum=fk.conkey[array_position(fk.confkey,
      (select attnum from pg_catalog.pg_attribute where attrelid=fk.confrelid and attname='id'))]
    where fk.contype='f' and fk.confrelid='public.books'::regclass
    order by n.nspname,c.relname,a.attname
  loop
    if edge.nspname='public' and edge.relname='book_merge_receipts' then continue; end if;
    if edge.nspname<>'public' or edge.attname<>'book_id' or
       edge.relname not in ('reads','book_authors','book_moods','list_items') then
      execute format('select exists(select from %I.%I where %I=any($1))',
        edge.nspname,edge.relname,edge.attname) into linked using p_ids;
      if linked then
        raise exception 'Keep these records separate. A linked record (%) needs its own merge review.',edge.relname;
      end if;
      continue;
    end if;
    execute format('select coalesce(jsonb_agg(to_jsonb(r) order by to_jsonb(r)),''[]'') from
      (select * from %I.%I where %I=any($1) order by ctid for update) r',
      edge.nspname,edge.relname,edge.attname) into captured using p_ids;
    if captured='[]' then continue; end if;
    if exists(select from jsonb_array_elements(captured) r where (r->>'owner_id')::uuid is distinct from p_owner) then
      raise exception 'This merge cannot change another reader’s records.';
    end if;
    result := result || jsonb_build_object(edge.relname,captured);
  end loop;
  return result;
end;
$$;
revoke all on function public.book_merge_state(uuid[],uuid) from public,anon,authenticated,service_role;

-- A personal undo must never rewrite a household overlay or another reader's shared work.
create function public.guard_book_merge_scope(p_books jsonb, p_owner uuid) returns void
language plpgsql set search_path='' as $$
declare hid uuid;
begin
  if exists(select from jsonb_array_elements(p_books) b
    where b->>'removed_at' is not null or b->>'copy_inventory' is not null) then
    raise exception 'Keep both books to preserve their removal state or individual copies.';
  end if;
  if (select count(distinct regexp_replace(b->>'isbn','[-[:space:]]','','g'))
      from jsonb_array_elements(p_books) b where nullif(trim(b->>'isbn'),'') is not null)>1 then
    raise exception 'These books have different ISBNs. Keep distinct editions, or correct a mistaken ISBN before merging.';
  end if;
  select household_id into hid from public.household_members where user_id=p_owner for key share;
  if hid is not null then
    perform 1 from public.households where id=hid for update;
    if exists(select from jsonb_array_elements(p_books) b where b->>'ownership'='owned'
      or exists(select from public.household_works hw where hw.household_id=hid and hw.work_id=(b->>'corpus_work_id')::uuid)) then
      raise exception 'Keep these records separate while their details are shared with a household.';
    end if;
  end if;
end;
$$;
revoke all on function public.guard_book_merge_scope(jsonb,uuid) from public,anon,authenticated,service_role;

create function public.preview_reviewed_book_merge(p_primary uuid,p_loser uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare caller uuid := auth.uid(); snapshot jsonb;
begin
  if p_primary=p_loser or (select count(*) from public.books where owner_id=caller and id in(p_primary,p_loser))<>2 then
    raise exception 'Choose two books from your own library.';
  end if;
  snapshot := public.book_merge_state(array[p_primary,p_loser],caller);
  perform public.guard_book_merge_scope(snapshot->'books',caller);
  return jsonb_build_object('revision',encode(sha256(convert_to(snapshot::text,'UTF8')),'hex'),'reads',coalesce(jsonb_array_length(snapshot->'reads'),0));
end;
$$;

create function public.merge_reviewed_books(p_primary uuid,p_loser uuid,p_fields jsonb,
  p_primary_updated timestamptz,p_loser_updated timestamptz,p_revision text) returns void
language plpgsql security definer set search_path='' as $$
declare
  caller uuid := auth.uid();
  before_state jsonb;
  after_state jsonb;
  works_before jsonb;
  works_after jsonb;
  work_ids uuid[];
  receipt uuid;
begin
  if caller is null or p_primary=p_loser then raise exception 'Choose two personal books.'; end if;
  perform public.lock_library_book_owner_insert(caller);
  -- Establish ownership before inspecting or locking private edges.
  perform 1 from public.books where owner_id=caller and id in(p_primary,p_loser) order by id for update;
  if (select count(*) from public.books where owner_id=caller and id in(p_primary,p_loser))<>2 then
    raise exception 'Both books must be in your personal library.';
  end if;
  if exists(select from public.books b where b.id in(p_primary,p_loser) and b.updated_at is distinct from
    case when b.id=p_primary then p_primary_updated else p_loser_updated end) then
    raise exception 'A book changed. Reopen the review to compare the current details.';
  end if;
  before_state := public.book_merge_state(array[p_primary,p_loser],caller);
  if encode(sha256(convert_to(before_state::text,'UTF8')),'hex') is distinct from p_revision then raise exception 'A linked record changed. Reopen the comparison.'; end if;
  perform public.guard_book_merge_scope(before_state->'books',caller);
  select array_agg(distinct corpus_work_id) into work_ids from public.books where id in(p_primary,p_loser);
  perform 1 from public.works where id=any(work_ids) order by id for update;
  select jsonb_agg(to_jsonb(w) order by id) into works_before from public.works w where id=any(work_ids);
  if not exists(select from public.books b where b.id=p_loser and public.book_corpus_binding_is_unambiguous(
    b.corpus_work_id,b.title,coalesce(nullif(b.authors_display,''),trim(concat_ws(' ',b.author_first,b.author_last))),b.isbn)) then
    raise exception 'The other book’s catalog link needs review before a reversible merge.';
  end if;
  if exists(select from public.book_merge_receipts where survivor_id in(p_primary,p_loser)) then
    raise exception 'Undo or finish the previous merge before merging either book again.';
  end if;
  insert into public.book_merge_receipts(owner_id,survivor_id,other_id,before_rows,after_rows)
    values(caller,p_primary,p_loser,before_state,'null'::jsonb) returning receipt_id into receipt;
  -- Move all read events intact, including distinct reads on the same date and newer log columns.
  update public.reads set book_id=p_primary where book_id=p_loser;
  if coalesce(jsonb_array_length(before_state->'reads'),0)>0 then
    p_fields := coalesce(p_fields,'{}') || '{"read_status":"Read"}'::jsonb;
  end if;
  perform public.merge_books_authoritative(p_primary,p_loser,p_fields);
  select jsonb_agg(to_jsonb(w) order by id) into works_after from public.works w where id=any(work_ids);
  if works_before is distinct from works_after then raise exception 'Keep these records separate. This merge would change shared catalog details.'; end if;
  after_state := public.book_merge_state(array[p_primary],caller);
  perform public.guard_book_merge_scope(after_state->'books',caller);
  update public.book_merge_receipts set after_rows=after_state where survivor_id=p_primary;
  -- Prove the exact inverse with the current triggers and schema before accepting the merge.
  -- Roll back the successful rehearsal only. Any actual restoration failure aborts the merge.
  begin
    perform public.undo_reviewed_book_merge(p_primary,receipt);
    raise exception using errcode='ZMU01',message='Roll back verified undo rehearsal';
  exception when sqlstate 'ZMU01' then null;
  end;
end;
$$;

-- Restore only the columns actually changed during the merge, from the server-owned snapshot.
create function public.undo_reviewed_book_merge(p_primary uuid,p_receipt uuid) returns void
language plpgsql security definer set search_path='' as $$
declare
  caller uuid := auth.uid();
  receipt public.book_merge_receipts;
  survivor jsonb;
  other_book jsonb;
  set_columns text;
  edge text;
  before_normal jsonb;
  restored jsonb;
begin
  perform public.lock_library_book_owner_insert(caller);
  perform 1 from public.books where id=p_primary and owner_id=caller for update;
  select * into receipt from public.book_merge_receipts where survivor_id=p_primary and receipt_id=p_receipt and owner_id=caller for update;
  if not found then raise exception 'No merge is available to undo.'; end if;
  if public.book_merge_state(array[p_primary],caller) <> receipt.after_rows
    or exists(select from public.books where id=receipt.other_id) then
    raise exception 'The merged book or its linked records changed. Undo would overwrite later changes.';
  end if;
  perform public.guard_book_merge_scope(receipt.before_rows->'books',caller);
  select b into survivor from jsonb_array_elements(receipt.before_rows->'books') b where b->>'id'=p_primary::text;
  select b into other_book from jsonb_array_elements(receipt.before_rows->'books') b where b->>'id'=receipt.other_id::text;
  insert into public.books select * from jsonb_populate_record(null::public.books,other_book);
  update public.reads r set book_id=receipt.other_id
  where r.book_id=p_primary and r.owner_id=caller and exists(
    select from jsonb_array_elements(receipt.before_rows->'reads') original
    where original->>'id'=r.id::text and original->>'book_id'=receipt.other_id::text);
  for edge in select unnest(array['list_items','book_authors','book_moods']) loop
    execute format('delete from public.%I where book_id=$1 and owner_id=$2',edge) using p_primary,caller;
    execute format('insert into public.%I select * from jsonb_populate_recordset(null::public.%I,$1)',edge,edge)
      using coalesce(receipt.before_rows->edge,'[]'::jsonb);
  end loop;
  select string_agg(format('%I=original.%I',k,k),',') into set_columns from jsonb_object_keys(survivor) k
    where k not in ('id','owner_id','updated_at') and survivor->k is distinct from receipt.after_rows->'books'->0->k;
  if set_columns is not null then
    execute format('update public.books b set %s from jsonb_populate_record(null::public.books,$1) original where b.id=$2 and b.owner_id=$3',set_columns)
      using survivor,p_primary,caller;
  end if;
  restored := public.book_merge_state(array[p_primary,receipt.other_id],caller);
  before_normal := receipt.before_rows;
  -- The restoration itself is a new book revision. All other stored fields and links must match.
  foreach edge in array array['0','1'] loop
    before_normal := before_normal #- array['books',edge,'updated_at'];
    restored := restored #- array['books',edge,'updated_at'];
  end loop;
  if restored<>before_normal then raise exception 'Current library rules prevent exact restoration. The merge has been preserved.'; end if;
  delete from public.book_merge_receipts where survivor_id=p_primary;
end;
$$;

create function public.reviewed_book_merge_receipt(p_primary uuid) returns uuid
language sql stable security definer set search_path='' as $$
  select receipt_id from public.book_merge_receipts where survivor_id=p_primary and owner_id=(select auth.uid())
$$;
create function public.finish_reviewed_book_merge(p_primary uuid,p_receipt uuid) returns void
language sql security definer set search_path='' as $$
  delete from public.book_merge_receipts where survivor_id=p_primary and receipt_id=p_receipt and owner_id=(select auth.uid())
$$;
revoke all on function public.merge_reviewed_books(uuid,uuid,jsonb,timestamptz,timestamptz,text),
  public.undo_reviewed_book_merge(uuid,uuid), public.reviewed_book_merge_receipt(uuid),
  public.finish_reviewed_book_merge(uuid,uuid), public.preview_reviewed_book_merge(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.merge_reviewed_books(uuid,uuid,jsonb,timestamptz,timestamptz,text),
  public.undo_reviewed_book_merge(uuid,uuid), public.reviewed_book_merge_receipt(uuid),
  public.finish_reviewed_book_merge(uuid,uuid), public.preview_reviewed_book_merge(uuid,uuid) to authenticated;
commit;
