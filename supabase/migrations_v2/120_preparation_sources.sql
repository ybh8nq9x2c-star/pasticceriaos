-- Gli enum si usano solo dopo il commit di questa migrazione.
alter type public.movement_type add value if not exists 'preparation_output';
alter type public.ingredient_price_source add value if not exists 'production';
