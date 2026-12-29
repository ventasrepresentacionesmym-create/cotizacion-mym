-- Ejecutar UNA sola vez en Supabase: SQL Editor > New query > pegar > Run
-- Crea la tabla de órdenes de compra. No toca cotizaciones, clientes ni productos.
create table if not exists public.ordenes_compra (
  id uuid primary key default gen_random_uuid(),
  numero integer not null check (numero > 0),
  fecha date not null,
  proveedor_clave text not null,
  proveedor_nombre text not null,
  proveedor_nit text not null default '',
  proveedor_ciudad text not null default '',
  proveedor_direccion text not null default '',
  proveedor_telefono text not null default '',
  proveedor_asesor text not null default '',
  elaboro text not null default '',
  observaciones text not null default '',
  condiciones text not null default '',
  items jsonb not null default '[]'::jsonb,
  subtotal numeric not null default 0,
  iva numeric not null default 0,
  total numeric not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- Cada proveedor lleva su propio consecutivo, sin repetir
  unique (proveedor_clave, numero)
);

alter table public.ordenes_compra enable row level security;

-- La página no tiene inicio de sesión: entra con la clave pública (anon)
drop policy if exists "ordenes_compra_app" on public.ordenes_compra;
create policy "ordenes_compra_app" on public.ordenes_compra
  for all to anon, authenticated using (true) with check (true);

grant select, insert, update, delete on public.ordenes_compra to anon, authenticated;
