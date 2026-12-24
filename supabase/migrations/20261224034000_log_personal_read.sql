-- One completed reading and an optional current-status change, saved together.
create or replace function public.log_personal_read(
  p_book uuid, p_read uuid, p_started date, p_finished date, p_format text, p_rating numeric,
  p_physical_rating numeric, p_audio_rating numeric, p_notes text, p_status text,
  p_expected_status text, p_expected_progress integer
) returns void
language plpgsql security invoker set search_path = '' as $$
declare
  actor uuid := auth.uid();
  current_book record;
  saved public.reads%rowtype;
begin
  select read_status, progress, reading_now_hidden into current_book from public.books
    where id = p_book and owner_id = actor and removed_at is null for update;
  if not found then
    raise exception using errcode = '42501', message = 'This book is unavailable.';
  end if;

  select * into saved from public.reads where id = p_read and owner_id = actor;
  if found then
    if row(saved.book_id, saved.started_on, saved.read_on, saved.format, saved.rating,
           saved.physical_rating, saved.audio_rating, saved.notes)
       is distinct from row(p_book, p_started, p_finished, p_format, p_rating,
           p_physical_rating, p_audio_rating, p_notes)
       or (p_status is not null and current_book.read_status is distinct from p_status) then
      raise exception using errcode = 'PT409', message = 'This read was already saved. Reopen the journal to review it.';
    end if;
    return;
  end if;

  if p_status is not null and (current_book.read_status is distinct from p_expected_status
     or coalesce(current_book.progress, 0) is distinct from p_expected_progress) then
    raise exception using errcode = 'PT409', message = 'Your reading status or progress changed. Reopen the journal to review it.';
  end if;
  insert into public.reads(id, owner_id, book_id, started_on, read_on, format, rating,
                           physical_rating, audio_rating, notes)
    values(p_read, actor, p_book, p_started, p_finished, p_format, p_rating,
           p_physical_rating, p_audio_rating, p_notes);
  if p_status is not null then
    update public.books set read_status = p_status,
      progress = case
        when p_status = 'Read' then 100
        -- Reading again after logging a completion starts at zero, except when
        -- resuming an explicitly retained place or continuing an active read.
        when p_status = 'Reading' and current_book.read_status not in ('Reading','DNF')
          and not (current_book.read_status = 'Unread' and coalesce(current_book.progress, 0) > 0)
          then 0
        else current_book.progress end,
      reading_now_hidden = case when p_status = 'Reading' then false else current_book.reading_now_hidden end
      where id = p_book and owner_id = actor;
    if not found then
      raise exception using errcode = '42501', message = 'The current reading status could not be saved.';
    end if;
  end if;
end;
$$;
revoke all on function public.log_personal_read(uuid,uuid,date,date,text,numeric,numeric,numeric,text,text,text,integer)
  from public, anon, authenticated, service_role;
grant execute on function public.log_personal_read(uuid,uuid,date,date,text,numeric,numeric,numeric,text,text,text,integer)
  to authenticated;
