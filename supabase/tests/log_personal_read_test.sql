begin;
select plan(15);
insert into auth.users(id, aud, role, email) values
  ('abababab-8404-4000-9000-000000000001','authenticated','authenticated','journal-owner@example.invalid'),
  ('abababab-8404-4000-9000-000000000002','authenticated','authenticated','journal-second@example.invalid');
insert into public.books(id, owner_id, title, read_status, progress) values
  ('abababab-8404-4000-9000-000000000003','abababab-8404-4000-9000-000000000001','Current log fixture','Reading',48);
create function pg_temp.log_entry(n integer, choice text, expected text, progress integer, started date default null)
returns void language sql security invoker as $$
  select public.log_personal_read('abababab-8404-4000-9000-000000000003',
    ('abababab-8404-4000-9000-' || lpad(n::text,12,'0'))::uuid, started,'2026-01-02',
    null,null,null,null,'Reader note',choice,expected,progress)
$$;
set local role authenticated;
select set_config('request.jwt.claim.sub','abababab-8404-4000-9000-000000000002',true);
select throws_ok('select pg_temp.log_entry(4,''Read'',''Reading'',48)','42501',null,'another reader cannot log the owner’s book');
select set_config('request.jwt.claim.sub','abababab-8404-4000-9000-000000000001',true);
select throws_ok('select pg_temp.log_entry(4,''Read'',''Reading'',48,''2026-01-03'')','23514',null,'invalid dates refuse the write');
select throws_ok('select pg_temp.log_entry(4,''Read'',''Reading'',40)','PT409',null,'later progress refuses a status overwrite');
select throws_ok('select pg_temp.log_entry(4,''Other'',''Reading'',48)','23514',null,'unsupported status rolls back the inserted completion');
select is((select count(*) from public.reads where book_id='abababab-8404-4000-9000-000000000003'),0::bigint,'failed requests leave no completion');
select pg_temp.log_entry(4,null,'Reading',40);
select is((select progress::int from public.books where id='abababab-8404-4000-9000-000000000003'),48,'keep current preserves the current place');
select pg_temp.log_entry(5,'Read','Reading',48);
select pg_temp.log_entry(5,'Read','Reading',48);
select is((select count(*) from public.reads where book_id='abababab-8404-4000-9000-000000000003'),2::bigint,'replaying a committed request keeps one entry per read');
select is((select progress::int from public.books where id='abababab-8404-4000-9000-000000000003'),100,'mark read sets completion progress');
select pg_temp.log_entry(6,'Reading','Read',100);
select is((select progress::int from public.books where id='abababab-8404-4000-9000-000000000003'),0,'starting a new reread resets completed progress');
select throws_ok('select pg_temp.log_entry(5,''Read'',''Reading'',48)','PT409',null,'an old retry cannot overwrite the new reread');
update public.books set progress=25 where id='abababab-8404-4000-9000-000000000003';
select pg_temp.log_entry(7,'Unread','Reading',25);
select is((select read_status from public.books where id='abababab-8404-4000-9000-000000000003'),'Unread','explicitly setting aside preserves the entry');
select pg_temp.log_entry(8,'Reading','Unread',25);
select is((select progress::int from public.books where id='abababab-8404-4000-9000-000000000003'),25,'resuming retains the paused place');
select pg_temp.log_entry(9,'DNF','Reading',25);
select is((select read_status from public.books where id='abababab-8404-4000-9000-000000000003'),'DNF','the current book can be marked DNF');
select pg_temp.log_entry(10,'unset','DNF',25);
select is((select read_status from public.books where id='abababab-8404-4000-9000-000000000003'),'unset','reader can clear the current status');
update public.books set read_status='Unread', progress=100 where id='abababab-8404-4000-9000-000000000003';
select pg_temp.log_entry(11,'Reading','Unread',100);
select is((select progress::int from public.books where id='abababab-8404-4000-9000-000000000003'),100,'Unread with a retained place uses the same resume rule as Start reading');
select * from finish();
rollback;
