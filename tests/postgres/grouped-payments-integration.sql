\set ON_ERROR_STOP on
begin;
insert into auth.users values ('11111111-1111-4111-8111-111111111111'),('22222222-2222-4222-8222-222222222222'),('33333333-3333-4333-8333-333333333333');
insert into public.companies values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'),('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');
insert into public.company_members values
 ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','11111111-1111-4111-8111-111111111111','owner'),
 ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','22222222-2222-4222-8222-222222222222','member'),
 ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','33333333-3333-4333-8333-333333333333','owner');
insert into public.bank_accounts values
 ('aaaa0000-0000-4000-8000-000000000001','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','Banco teste','bank'),
 ('bbbb0000-0000-4000-8000-000000000001','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','Outro banco','bank');
insert into public.bank_statement_imports(id,company_id,bank_account_id,file_name,file_sha256,file_format,status,created_by)
values ('aaaa0000-0000-4000-8000-000000000002','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aaaa0000-0000-4000-8000-000000000001','fixture',repeat('a',64),'csv','imported','11111111-1111-4111-8111-111111111111');
insert into public.bank_statement_entries(id,company_id,bank_account_id,import_id,posted_at,description,amount_cents,fingerprint)
values
 ('aaaa0000-0000-4000-8000-000000000003','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aaaa0000-0000-4000-8000-000000000001','aaaa0000-0000-4000-8000-000000000002','2026-11-09','Pagamento lote 1',-30000,'e1'),
 ('aaaa0000-0000-4000-8000-000000000004','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aaaa0000-0000-4000-8000-000000000001','aaaa0000-0000-4000-8000-000000000002','2026-11-09','Pagamento lote 2',-30000,'e2'),
 ('aaaa0000-0000-4000-8000-000000000005','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aaaa0000-0000-4000-8000-000000000001','aaaa0000-0000-4000-8000-000000000002','2026-11-09','Split Vloz',-30000,'e3'),
 ('aaaa0000-0000-4000-8000-000000000006','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aaaa0000-0000-4000-8000-000000000001','aaaa0000-0000-4000-8000-000000000002','2026-11-09','Pagamento individual',-10000,'e4');
insert into public.transactions values
 ('aaaa0000-0000-4000-8000-000000000011','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','NF 1',10000,'2026-11-01','2026-11-09','expense','paid',null,null,null,'t1'),
 ('aaaa0000-0000-4000-8000-000000000012','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','NF 2',20000,'2026-11-02','2026-11-09','expense','paid',null,'aaaa0000-0000-4000-8000-000000000001',null,'t2'),
 ('aaaa0000-0000-4000-8000-000000000013','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','NF outra conta',20000,'2026-11-02','2026-11-09','expense','paid',null,'bbbb0000-0000-4000-8000-000000000001',null,'t3'),
 ('aaaa0000-0000-4000-8000-000000000014','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','NF outro dia',20000,'2026-11-10','2026-11-10','expense','paid',null,null,null,'t4'),
 ('aaaa0000-0000-4000-8000-000000000015','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','NF menor',3000,'2026-11-09','2026-11-09','expense','paid',null,null,null,'t6'),
 ('bbbb0000-0000-4000-8000-000000000012','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','Outra empresa',20000,'2026-11-02','2026-11-09','expense','paid',null,null,null,'t5');
set local role authenticated;
select set_config('request.jwt.claim.sub','11111111-1111-4111-8111-111111111111',true);
do $test$
declare c uuid:='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'; e uuid:='aaaa0000-0000-4000-8000-000000000003'; e2 uuid:='aaaa0000-0000-4000-8000-000000000004';
 t1 uuid:='aaaa0000-0000-4000-8000-000000000011'; t2 uuid:='aaaa0000-0000-4000-8000-000000000012'; b uuid:='aaaa0000-0000-4000-8000-000000000001'; j jsonb;
begin
 j:=public.preview_grouped_bank_queue(c,'2026-11-01');
 if jsonb_array_length(j->'debits')<>3 or jsonb_array_length(j->'titles')<>3 then raise exception 'wrong queue inventory: %',j;end if;
 if exists(select 1 from jsonb_array_elements(j->'debits') r where r->>'entryId'='aaaa0000-0000-4000-8000-000000000005') then raise exception 'queue includes special split';end if;
 if exists(select 1 from public.bank_statement_group_links) then raise exception 'preview wrote group';end if;
 if jsonb_array_length(public.preview_grouped_bank_queue(c,'2026-10-01')->'debits')<>0 then raise exception 'wrong period';end if;
 begin perform public.preview_grouped_bank_queue(c,'2026-11-02');raise exception 'invalid month accepted';exception when raise_exception then if sqlerrm='invalid month accepted' then raise;end if;end;
 j:=public.preview_grouped_bank_payment(c,e);
 if j->>'state'<>'pending' or jsonb_array_length(j->'titles')<>3 then raise exception 'preview leaked or missed candidates: %',j; end if;
 begin perform public.confirm_grouped_bank_payment(c,e,array[t1,'aaaa0000-0000-4000-8000-000000000015'::uuid],'soma menor');raise exception 'accepted wrong sum';exception when raise_exception then if sqlerrm='accepted wrong sum' then raise;end if;end;
 begin perform public.confirm_grouped_bank_payment(c,e,array[t1,t1],'duplicado'); raise exception 'accepted duplicate'; exception when raise_exception then if sqlerrm='accepted duplicate' then raise;end if;end;
 begin perform public.confirm_grouped_bank_payment(c,e,array[t1,'aaaa0000-0000-4000-8000-000000000013'::uuid],'outra conta');raise exception 'accepted other account';exception when raise_exception then if sqlerrm='accepted other account' then raise;end if;end;
 begin perform public.confirm_grouped_bank_payment(c,e,array[t1,'aaaa0000-0000-4000-8000-000000000014'::uuid],'outro dia');raise exception 'accepted date';exception when raise_exception then if sqlerrm='accepted date' then raise;end if;end;
 begin perform public.confirm_grouped_bank_payment(c,e,array[t1,'bbbb0000-0000-4000-8000-000000000012'::uuid],'outra empresa');raise exception 'accepted outsider';exception when raise_exception then if sqlerrm='accepted outsider' then raise;end if;end;
 begin perform public.confirm_grouped_bank_payment(c,'aaaa0000-0000-4000-8000-000000000005',array[t1,t2],'split');raise exception 'accepted split';exception when raise_exception then if sqlerrm='accepted split' then raise;end if;end;
 if exists(select 1 from public.bank_statement_group_links) then raise exception 'partial rows from rejected group';end if;
 if public.confirm_grouped_bank_payment(c,e,array[t1,t2],'comprovante 123')<>2 then raise exception 'confirm failed';end if;
 if (select grouped_transaction_count from public.bank_statement_entries where id=e)<>2 then raise exception 'group not counted';end if;
 if (select bank_account_id from public.transactions where id=t1) is distinct from b then raise exception 'missing account not set';end if;
 if (select count(*) from public.bank_statement_group_links where entry_id=e and revoked_at is null)<>2 then raise exception 'missing links';end if;
 j:=public.preview_grouped_bank_queue(c,'2026-11-01');
 if exists(select 1 from jsonb_array_elements(j->'titles') r where r->>'id' in (t1::text,t2::text)) or exists(select 1 from jsonb_array_elements(j->'debits') r where r->>'entryId'=e::text) then raise exception 'queue includes reserved group';end if;
 if public.preview_grouped_bank_payment(c,e)->>'state'<>'matched'  then raise exception 'matched group not visible';end if;
 if exists(select 1 from jsonb_array_elements(public.preview_grouped_bank_payment(c,e2)->'titles') r where r->>'id' in (t1::text,t2::text)) then raise exception 'reserved titles exposed';end if;
 if exists(select 1 from jsonb_array_elements(public.preview_bank_statement_batch(c,'2026-11-01')->'rows') r where r->>'transactionId'=t1::text) then raise exception 'legacy batch offers reserved title';end if;
 begin perform public.confirm_grouped_bank_payment(c,e2,array[t1,t2],'duplicado');raise exception 'accepted reused';exception when raise_exception then if sqlerrm='accepted reused' then raise;end if;end;
 begin update public.bank_statement_entries set reconciliation_status='matched',matched_transaction_id=t1 where id='aaaa0000-0000-4000-8000-000000000006';raise exception 'legacy reused';exception when raise_exception then if sqlerrm='legacy reused' then raise;end if;end;
 begin update public.transactions set amount_cents=999 where id=t1;raise exception 'edited grouped title';exception when raise_exception then if sqlerrm='edited grouped title' then raise;end if;end;
 begin update public.bank_statement_entries set reconciliation_status='unmatched' where id=e;raise exception 'unlinked outside RPC';exception when raise_exception then if sqlerrm='unlinked outside RPC' then raise;end if;when check_violation then null;end;
 if public.revoke_grouped_bank_payment(c,e)<>2 then raise exception 'revoke failed';end if;
 if (select bank_account_id from public.transactions where id=t1) is not null then raise exception 'previous null not restored';end if;
 if (select bank_account_id from public.transactions where id=t2) is distinct from b then raise exception 'existing account overwritten';end if;
 if (select count(*) from public.bank_statement_group_links where entry_id=e and revoked_at is not null and revoked_by=auth.uid())<>2 then raise exception 'missing audit';end if;
 if (select reconciliation_status from public.bank_statement_entries where id=e)<>'unmatched' then raise exception 'entry not restored';end if;
 j:=public.preview_grouped_bank_queue(c,'2026-11-01');
 if not exists(select 1 from jsonb_array_elements(j->'titles') r where r->>'id'=t1::text) or not exists(select 1 from jsonb_array_elements(j->'debits') r where r->>'entryId'=e::text) then raise exception 'queue did not release revoked group';end if;
 if public.confirm_grouped_bank_payment(c,e2,array[t1,t2],'novo comprovante')<>2 then raise exception 'released titles not reusable';end if;
end $test$;
select set_config('request.jwt.claim.sub','22222222-2222-4222-8222-222222222222',true);
do $$begin
 begin perform public.revoke_grouped_bank_payment('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aaaa0000-0000-4000-8000-000000000004');raise exception 'member wrote';exception when raise_exception then if sqlerrm='member wrote' then raise;end if;end;
end $$;
select set_config('request.jwt.claim.sub','33333333-3333-4333-8333-333333333333',true);
do $$begin
 if exists(select 1 from public.bank_statement_group_links) then raise exception 'cross-company audit visible';end if;
 begin perform public.preview_grouped_bank_queue('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','2026-11-01');raise exception 'cross company queue';exception when raise_exception then if sqlerrm='cross company queue' then raise;end if;end;
 begin perform public.preview_grouped_bank_payment('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aaaa0000-0000-4000-8000-000000000004');raise exception 'cross company preview';exception when raise_exception then if sqlerrm='cross company preview' then raise;end if;end;
end $$;
reset role;
rollback;
select 'GROUPED BANK PAYMENTS: PASS' as result;
