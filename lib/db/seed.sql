-- Seed data for the demo.
--
-- Outdoor and footwear specialty retail. Small enough to read in one sitting,
-- and shaped so the interesting cases actually exist:
--
--   * the same product costs different money in two regions
--   * one product is on promotion right now, through an effective-dated row
--   * a size is in stock in one store and not another
--   * one order is mid-flight and one is delivered
--
-- Those are the cases that catch an assistant answering from memory.

truncate order_items, orders, inventory, prices, variants, products, stores restart identity cascade;

insert into stores (id, name, region, city, state) values
  ('atx-01', 'Austin Domain',       'south',    'Austin',   'TX'),
  ('den-01', 'Denver Cherry Creek', 'mountain', 'Denver',   'CO'),
  ('sea-01', 'Seattle Ballard',     'pacific',  'Seattle',  'WA');

insert into products (sku, name, brand, category, description) values
  ('TR-4410', 'Ridgeline Trail Runner',  'Cascade',  'Footwear',
   'Lightweight trail running shoe with a 6mm drop and a rock plate.'),
  ('HB-2203', 'Summit 45L Pack',         'Cascade',  'Packs',
   'Internal frame pack for two to three night trips.'),
  ('JK-7781', 'Stormline Rain Shell',    'Northpine','Outerwear',
   'Three-layer waterproof shell, pit zips, helmet-compatible hood.');

insert into variants (variant_sku, sku, size, width, color) values
  ('TR-4410-100-D', 'TR-4410', '10',  'D',   'Slate'),
  ('TR-4410-100-W', 'TR-4410', '10',  'EE',  'Slate'),
  ('TR-4410-105-D', 'TR-4410', '10.5','D',   'Slate'),
  ('TR-4410-110-W', 'TR-4410', '11',  'EE',  'Clay'),
  ('HB-2203-OS-R',  'HB-2203', 'OS',  'R',   'Moss'),
  ('JK-7781-MD-R',  'JK-7781', 'M',   'R',   'Black'),
  ('JK-7781-LG-R',  'JK-7781', 'L',   'R',   'Black');

-- The wide 10 is the one that is stocked in Austin and nowhere else. That is
-- the demo question, and it has to be true in the data rather than in a
-- prompt.
insert into inventory (variant_sku, store_id, on_hand, reserved) values
  ('TR-4410-100-D', 'atx-01', 4, 1),
  ('TR-4410-100-D', 'den-01', 2, 0),
  ('TR-4410-100-D', 'sea-01', 0, 0),
  ('TR-4410-100-W', 'atx-01', 2, 0),
  ('TR-4410-100-W', 'den-01', 0, 0),
  ('TR-4410-100-W', 'sea-01', 0, 0),
  ('TR-4410-105-D', 'atx-01', 0, 0),
  ('TR-4410-105-D', 'den-01', 5, 2),
  ('TR-4410-110-W', 'sea-01', 3, 0),
  ('HB-2203-OS-R',  'atx-01', 6, 0),
  ('HB-2203-OS-R',  'den-01', 11, 1),
  ('HB-2203-OS-R',  'sea-01', 2, 0),
  ('JK-7781-MD-R',  'atx-01', 1, 1),
  ('JK-7781-MD-R',  'sea-01', 7, 0),
  ('JK-7781-LG-R',  'den-01', 4, 0);

-- Regional difference on the trail runner, and a live promotion on the shell
-- that an assistant working from last month's catalog would miss. The shell's
-- southern price has no gap in it: list, then the promotion, then back to list.
-- A gap would make getPrice return "no price on file" on the demo's own
-- question, which is correct behaviour answering the wrong question.
insert into prices (sku, region, price_cents, effective_from, effective_to) values
  ('TR-4410', 'south',    14000, date '2026-01-01', null),
  ('TR-4410', 'mountain', 14500, date '2026-01-01', null),
  ('TR-4410', 'pacific',  14500, date '2026-01-01', null),
  ('HB-2203', 'south',    22900, date '2026-01-01', null),
  ('HB-2203', 'mountain', 22900, date '2026-01-01', null),
  ('HB-2203', 'pacific',  23900, date '2026-01-01', null),
  ('JK-7781', 'south',    31900, date '2026-01-01', date '2026-11-30'),
  ('JK-7781', 'south',    27900, date '2026-12-01', date '2027-03-31'),
  ('JK-7781', 'south',    31900, date '2027-04-01', null),
  ('JK-7781', 'mountain', 31900, date '2026-01-01', null),
  ('JK-7781', 'pacific',  31900, date '2026-01-01', null);

insert into orders (id, email, status, placed_at, ship_eta, store_id, tracking) values
  ('SO-558201', 'dana.reyes@example.com', 'shipped',
   timestamptz '2026-11-28 14:12:00-06', date '2026-12-06', 'atx-01', '1Z999AA10123456784'),
  ('SO-558477', 'dana.reyes@example.com', 'picking',
   timestamptz '2026-12-02 09:40:00-06', date '2026-12-09', 'atx-01', null),
  ('SO-551030', 'sam.okafor@example.com', 'delivered',
   timestamptz '2026-11-09 17:05:00-07', date '2026-11-14', 'den-01', '1Z999AA10198765432');

-- unit_cents is what was charged then, which is not today's price on the
-- shell. "Why was I charged more than it says now" is a real support call and
-- the data has to be able to answer it.
insert into order_items (order_id, variant_sku, quantity, unit_cents) values
  ('SO-558201', 'JK-7781-MD-R',  1, 31900),
  ('SO-558201', 'HB-2203-OS-R',  1, 22900),
  ('SO-558477', 'TR-4410-100-W', 1, 14000),
  ('SO-551030', 'TR-4410-105-D', 1, 14500);
