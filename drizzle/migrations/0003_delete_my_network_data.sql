create or replace function public.delete_my_network_data(_network_id text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  removed_networks integer := 0;
  removed_shares integer := 0;
  removed_views integer := 0;
begin
  if uid is null then
    raise exception 'Sign in to delete account data.';
  end if;
  delete from public.network_shares where owner_id = uid and (_network_id is null or network_id = _network_id);
  get diagnostics removed_shares = row_count;
  delete from public.networks where user_id = uid and (_network_id is null or id = _network_id);
  get diagnostics removed_networks = row_count;
  if _network_id is null then
    delete from public.network_share_views where viewer_id = uid;
    get diagnostics removed_views = row_count;
  end if;
  return jsonb_build_object('networks', removed_networks, 'shares', removed_shares, 'views', removed_views);
end;
$$;
revoke execute on function public.delete_my_network_data(text) from public, anon;
grant execute on function public.delete_my_network_data(text) to authenticated;