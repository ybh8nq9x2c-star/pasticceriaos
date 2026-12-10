// =============================================================================
// modules/whatsapp/catalog.ts — nomi che il canale può riconoscere: ricette,
// ingredienti e fornitori ATTIVI dell'organizzazione del titolare collegato.
// Letti con i servizi del modulo catalog nel contesto del titolare (RLS): un
// nome di un'altra organizzazione non può comparire.
// =============================================================================
import 'server-only';
import { mapSupabaseError } from '@/lib/errors';
import { createClient } from '@/lib/supabase/server';
import { listIngredients, listSuppliersWithChannel } from '@/modules/catalog/service';
import { requireOrgId } from '@/modules/identity/service';
import type { Catalog } from './frames';

export async function loadCatalog(): Promise<Catalog> {
  const orgId = await requireOrgId();
  const supabase = await createClient();
  // Lettura inline dichiarata (modules/AGENTS.md): la resa in pezzi non è nel
  // tipo di lista del catalogo e serve solo qui, per le conversioni dimostrabili.
  const recipesQuery = supabase
    .from('recipes')
    .select('id, name, base_portions, yield_quantity, yield_unit')
    .eq('organization_id', orgId)
    .eq('is_active', true)
    .order('name');
  const [recipes, ingredients, suppliers] = await Promise.all([recipesQuery, listIngredients(true), listSuppliersWithChannel(true)]);
  if (recipes.error) throw mapSupabaseError(recipes.error);
  return {
    recipes: (recipes.data ?? []).map((r) => ({
      id: r.id, name: r.name, basePortions: Number(r.base_portions),
      // Pezzi per infornata SOLO se dichiarati sulla ricetta: le porzioni non sono pezzi.
      piecesPerBatch: r.yield_unit === 'pz' && r.yield_quantity !== null ? Number(r.yield_quantity) : null,
    })),
    ingredients: ingredients.map((i) => ({ id: i.id, name: i.name, unit: i.unit, supplierId: i.supplierId, unitPrice: i.unitPrice })),
    suppliers: suppliers.map((s) => ({
      id: s.id, name: s.name, connected: s.channel === 'bakeryos',
      connectionId: s.channel === 'bakeryos' ? s.connectionId : null, supplierOrgId: s.channel === 'bakeryos' ? s.supplierOrgId : null,
      email: s.email ?? null, createdAt: s.createdAt ?? null,
    })),
  };
}
