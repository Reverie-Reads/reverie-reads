begin;
select no_plan();
select ok(not has_table_privilege('authenticated','public.book_merge_receipts','select'),'raw saved row images are private');
select ok(not has_table_privilege('authenticated','public.book_merge_receipts','insert'),'clients cannot forge a receipt');
select ok(not has_function_privilege('anon','public.undo_reviewed_book_merge(uuid,uuid)','execute'),'anonymous cannot invoke undo');
select ok(not has_function_privilege('authenticated','public.book_merge_state(uuid[],uuid)','execute'),'internal snapshot helper cannot be called by clients');

insert into auth.users(id,aud,role,email,created_at,updated_at) values
('12345678-0000-4000-8000-000000000001','authenticated','authenticated','reviewed-merge@example.test',now(),now()),
('12345678-0000-4000-8000-000000000002','authenticated','authenticated','other-reader@example.test',now(),now());
set local role authenticated;
select set_config('request.jwt.claim.sub','12345678-0000-4000-8000-000000000001',true);
insert into public.books(id,owner_id,title,rating) values
('12345678-0010-4000-8000-000000000001',auth.uid(),'Merge fixture',3),
('12345678-0010-4000-8000-000000000002',auth.uid(),'Merge fixture',5);
insert into public.reads(id,book_id,owner_id,read_on,started_on,notes) values
('12345678-0020-4000-8000-000000000001','12345678-0010-4000-8000-000000000001',auth.uid(),'2026-04-10','2026-04-01','First entry'),
('12345678-0020-4000-8000-000000000002','12345678-0010-4000-8000-000000000002',auth.uid(),'2026-04-10','2026-03-25','Separate reread');
insert into public.lists(id,owner_id,name,kind) values('12345678-0030-4000-8000-000000000001',auth.uid(),'Merge shelf','tbr');
insert into public.list_items(list_id,book_id,owner_id) values('12345678-0030-4000-8000-000000000001','12345678-0010-4000-8000-000000000002',auth.uid());
create temporary table review as
select a.id a,b.id b,a.updated_at av,b.updated_at bv,public.preview_reviewed_book_merge(a.id,b.id) preview from public.books a,public.books b
where a.id='12345678-0010-4000-8000-000000000001' and b.id='12345678-0010-4000-8000-000000000002';
select is((select (preview->>'reads')::integer from review),2,'preview includes separate same-date events');
select throws_ok($$select public.merge_reviewed_books(a,b,'{}',av,bv,'stale') from review$$,'P0001',null,'stale review refused');
select throws_ok($$select public.merge_reviewed_books(a,b,'{"rating":"invalid"}',av,bv,preview->>'revision') from review$$,null,null,'invalid winner rolls whole transaction back');
create temporary table shared_before as select w.id,to_jsonb(w) image, w.xmin::text row_version from public.works w
  join public.books b on b.corpus_work_id=w.id where b.id=(select b from review);
select lives_ok($$select public.merge_reviewed_books(a,b,'{"rating":5}',av,bv,preview->>'revision') from review$$,'reviewed pair commits');
select is((select count(*)::int from public.books),1,'one survivor');
select is((select w.xmin::text || to_jsonb(w)::text from public.works w join shared_before s on w.id=s.id),
  (select row_version||image::text from shared_before),'shared work metadata and revision preserved');
select is((select count(*)::int from public.reads where book_id=(select a from review)),2,'both same-date event IDs retained');
create temporary table receipt as select public.reviewed_book_merge_receipt(a) id from review;
select set_config('request.jwt.claim.sub','12345678-0000-4000-8000-000000000002',true);
select is((select public.reviewed_book_merge_receipt(a) from review),null::uuid,'another reader cannot see receipt');
select throws_ok($$select public.undo_reviewed_book_merge(a,id) from review,receipt$$,'P0001',null,'another reader cannot undo');
select set_config('request.jwt.claim.sub','12345678-0000-4000-8000-000000000001',true);
savepoint before_edit;
update public.reads set notes='Later edit' where id='12345678-0020-4000-8000-000000000002';
select throws_ok($$select public.undo_reviewed_book_merge(a,id) from review,receipt$$,'P0001',null,'later edit blocks undo');
rollback to before_edit;
select lives_ok($$select public.undo_reviewed_book_merge(a,id) from review,receipt$$,'owner undoes merge');
select is((select rating::integer from public.books where id=(select a from review)),3,'original rating restored');
select is((select book_id from public.reads where notes='Separate reread'),(select b from review),'same reread ID returns to original record');
select is((select book_id from public.list_items),(select b from review),'original shelf membership restored');
select throws_ok($$select public.undo_reviewed_book_merge(a,id) from review,receipt$$,'P0001',null,'consumed receipt cannot replay');
savepoint before_series;
insert into public.series(id,owner_id,name) values('12345678-0060-4000-8000-000000000001',auth.uid(),'Private series');
insert into public.series_entries(id,series_id,owner_id,position,title,book_id) values
  ('12345678-0070-4000-8000-000000000001','12345678-0060-4000-8000-000000000001',auth.uid(),1,'My entry',(select b from review));
select throws_ok($$select public.preview_reviewed_book_merge(a,b) from review$$,'P0001',null,'linked series entry requires independent review');
select is((select book_id from public.series_entries where id='12345678-0070-4000-8000-000000000001'),(select b from review),'series retains original position and book link');
rollback to before_series;
savepoint distinct_editions;
update public.books set isbn=case when id=(select a from review) then '9780143117841' else '9780141439518' end where owner_id=auth.uid();
select throws_ok($$select public.preview_reviewed_book_merge(a,b) from review$$,'P0001',null,'known different edition ISBNs must stay separate');
rollback to distinct_editions;
savepoint household;
reset role;
insert into public.households(id,name) values('12345678-0080-4000-8000-000000000001','Test household');
insert into public.household_members(household_id,user_id,role) values('12345678-0080-4000-8000-000000000001','12345678-0000-4000-8000-000000000001','owner');
set local role authenticated;
update public.books set ownership='owned' where id=(select b from review);
select throws_ok($$select public.preview_reviewed_book_merge(a,b) from review$$,'P0001',null,'a shared household record remains intact');
rollback to household;
-- Explicit copy identities protect multiple physical copies even when titles and authors match.
select public.save_copy_inventory((select b from review),0,'{"version":1,
  "editions":[{"id":"12345678-0040-4000-8000-000000000001","label":"Cloth","format":"hardcover","isbn":"","publisher":"","published":"","pages":null,"cover":""}],
  "copies":[{"id":"12345678-0050-4000-8000-000000000001","editionId":"12345678-0040-4000-8000-000000000001","state":"owned","label":"First","location":""},
            {"id":"12345678-0050-4000-8000-000000000002","editionId":"12345678-0040-4000-8000-000000000001","state":"owned","label":"Second","location":""}]}');
select throws_ok($$select public.preview_reviewed_book_merge(a,b) from review$$,'P0001',null,'explicit physical copies are unavailable for merge');
select is((select jsonb_array_length(copy_inventory->'copies') from public.books where id=(select b from review)),2,'both physical copy IDs retained');
select * from finish();
rollback;
