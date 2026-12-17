// =============================================================================
// lib/database.generated.ts — USCITA DEL GENERATORE: non modificare a mano.
// Comando: bash scripts/db/gen-types.sh (supabase gen types, schema public,
// database locale con la catena supabase/migrations_v2/CHAIN).
// Ultima migration della catena al momento della generazione: 148_ddt_provisional_prices.sql
// =============================================================================

export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[]

export type Database = {
  
  "public": {
          Tables: {
            "allergen_lots": {
                  Row: {
                    "created_at": string,"evidence": NonNullable<Json>,"expires_on": string | null,"finished_movement_id": string | null,"id": string,"kind": string,"lot_code": string,"name": string,"organization_id": string,"produced_on": string,"recipe_id": string,"run_id": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"evidence": NonNullable<Json>,"expires_on"?: string | null,"finished_movement_id"?: string | null,"id"?: string,"kind": string,"lot_code": string,"name": string,"organization_id": string,"produced_on": string,"recipe_id": string,"run_id"?: string | null
                  }
                  Update: {
                    "created_at"?: string,"evidence"?: NonNullable<Json>,"expires_on"?: string | null,"finished_movement_id"?: string | null,"id"?: string,"kind"?: string,"lot_code"?: string,"name"?: string,"organization_id"?: string,"produced_on"?: string,"recipe_id"?: string,"run_id"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "allergen_lots_finished_movement_id_fkey"
      columns: ["finished_movement_id"]
isOneToOne: true
      referencedRelation: "finished_goods_movements"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "allergen_lots_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "allergen_lots_recipe_id_fkey"
      columns: ["recipe_id"]
isOneToOne: false
      referencedRelation: "recipes"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "allergen_lots_recipe_id_fkey"
      columns: ["recipe_id"]
isOneToOne: false
      referencedRelation: "v_recipe_costs"
      referencedColumns: ["recipe_id"]
    },{
      foreignKeyName: "allergen_lots_recipe_id_fkey"
      columns: ["recipe_id"]
isOneToOne: false
      referencedRelation: "v_recipe_costs_with_source"
      referencedColumns: ["recipe_id"]
    },{
      foreignKeyName: "allergen_lots_run_id_fkey"
      columns: ["run_id"]
isOneToOne: true
      referencedRelation: "preparation_runs"
      referencedColumns: ["id"]
    }
                  ]
                },"allergen_reviews": {
                  Row: {
                    "composition": string | null,"contains_codes": (string)[],"context_hash": string,"expiry_days": number | null,"organization_id": string,"product_id": string | null,"recipe_id": string | null,"reviewed_at": string,"reviewed_by": string | null,"revision": string,"source": string | null,"traces": (string)[]
                  }
                  ComputedFields: never
                  Insert: {
                    "composition"?: string | null,"contains_codes": (string)[],"context_hash": string,"expiry_days"?: number | null,"organization_id": string,"product_id"?: string | null,"recipe_id"?: string | null,"reviewed_at"?: string,"reviewed_by"?: string | null,"revision"?: string,"source"?: string | null,"traces": (string)[]
                  }
                  Update: {
                    "composition"?: string | null,"contains_codes"?: (string)[],"context_hash"?: string,"expiry_days"?: number | null,"organization_id"?: string,"product_id"?: string | null,"recipe_id"?: string | null,"reviewed_at"?: string,"reviewed_by"?: string | null,"revision"?: string,"source"?: string | null,"traces"?: (string)[]
                  }
                  Relationships: [
                    {
      foreignKeyName: "allergen_reviews_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "allergen_reviews_product_id_fkey"
      columns: ["product_id"]
isOneToOne: true
      referencedRelation: "ingredient_products"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "allergen_reviews_product_id_fkey"
      columns: ["product_id"]
isOneToOne: true
      referencedRelation: "v_ingredient_requirements"
      referencedColumns: ["ingredient_product_id"]
    },{
      foreignKeyName: "allergen_reviews_product_id_fkey"
      columns: ["product_id"]
isOneToOne: true
      referencedRelation: "v_preparation_inputs"
      referencedColumns: ["input_id"]
    },{
      foreignKeyName: "allergen_reviews_product_id_fkey"
      columns: ["product_id"]
isOneToOne: true
      referencedRelation: "v_price_heads"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "allergen_reviews_recipe_id_fkey"
      columns: ["recipe_id"]
isOneToOne: true
      referencedRelation: "recipes"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "allergen_reviews_recipe_id_fkey"
      columns: ["recipe_id"]
isOneToOne: true
      referencedRelation: "v_recipe_costs"
      referencedColumns: ["recipe_id"]
    },{
      foreignKeyName: "allergen_reviews_recipe_id_fkey"
      columns: ["recipe_id"]
isOneToOne: true
      referencedRelation: "v_recipe_costs_with_source"
      referencedColumns: ["recipe_id"]
    }
                  ]
                },"analytics_cost_basis": {
                  Row: {
                    "cost": number | null,"organization_id": string,"origin": string,"origin_id": string,"recipe_id": string | null,"regime": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "cost"?: number | null,"organization_id": string,"origin": string,"origin_id": string,"recipe_id"?: string | null,"regime"?: string | null
                  }
                  Update: {
                    "cost"?: number | null,"organization_id"?: string,"origin"?: string,"origin_id"?: string,"recipe_id"?: string | null,"regime"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "analytics_cost_basis_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    }
                  ]
                },"audit_logs": {
                  Row: {
                    "action": string,"actor_user_id": string | null,"created_at": string,"entity_id": string | null,"entity_type": string,"id": string,"metadata": NonNullable<Json>,"org_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "action": string,"actor_user_id"?: string | null,"created_at"?: string,"entity_id"?: string | null,"entity_type": string,"id"?: string,"metadata"?: NonNullable<Json>,"org_id": string
                  }
                  Update: {
                    "action"?: string,"actor_user_id"?: string | null,"created_at"?: string,"entity_id"?: string | null,"entity_type"?: string,"id"?: string,"metadata"?: NonNullable<Json>,"org_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "audit_logs_org_id_fkey"
      columns: ["org_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    }
                  ]
                },"command_keys": {
                  Row: {
                    "content_hash": string,"created_at": string,"created_by": string | null,"organization_id": string,"request_key": string,"result": NonNullable<Json>,"scope": string
                  }
                  ComputedFields: never
                  Insert: {
                    "content_hash": string,"created_at"?: string,"created_by"?: string | null,"organization_id": string,"request_key": string,"result": NonNullable<Json>,"scope": string
                  }
                  Update: {
                    "content_hash"?: string,"created_at"?: string,"created_by"?: string | null,"organization_id"?: string,"request_key"?: string,"result"?: NonNullable<Json>,"scope"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "command_keys_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    }
                  ]
                },"commercial_documents": {
                  Row: {
                    "comparison": Json | null,"content_sha256": string | null,"created_at": string,"delivery_date": string | null,"document_date": string,"document_number": string | null,"document_status": Database["public"]['Enums']["document_status"],"document_type": Database["public"]['Enums']["document_type"],"due_date": string | null,"einvoice": Json | null,"file_url": string | null,"goods_amount": number | null,"id": string,"marketplace_order_id": string | null,"matched_at": string | null,"notes": string | null,"organization_id": string,"other_amount": number | null,"purchase_order_id": string | null,"reading_coverage": string | null,"reading_detail": Json | null,"storage_path": string | null,"subtotal_amount": number | null,"supplier_id": string | null,"supplier_read": Json | null,"tax_amount": number | null,"total_amount": number | null,"transport_amount": number | null,"twin_document_id": string | null,"twin_relation": string | null,"updated_at": string,"uploaded_by_org_id": string | null,"vat_check": Json | null
                  }
                  ComputedFields: never
                  Insert: {
                    "comparison"?: Json | null,"content_sha256"?: string | null,"created_at"?: string,"delivery_date"?: string | null,"document_date": string,"document_number"?: string | null,"document_status"?: Database["public"]['Enums']["document_status"],"document_type": Database["public"]['Enums']["document_type"],"due_date"?: string | null,"einvoice"?: Json | null,"file_url"?: string | null,"goods_amount"?: number | null,"id"?: string,"marketplace_order_id"?: string | null,"matched_at"?: string | null,"notes"?: string | null,"organization_id": string,"other_amount"?: number | null,"purchase_order_id"?: string | null,"reading_coverage"?: string | null,"reading_detail"?: Json | null,"storage_path"?: string | null,"subtotal_amount"?: number | null,"supplier_id"?: string | null,"supplier_read"?: Json | null,"tax_amount"?: number | null,"total_amount"?: number | null,"transport_amount"?: number | null,"twin_document_id"?: string | null,"twin_relation"?: string | null,"updated_at"?: string,"uploaded_by_org_id"?: string | null,"vat_check"?: Json | null
                  }
                  Update: {
                    "comparison"?: Json | null,"content_sha256"?: string | null,"created_at"?: string,"delivery_date"?: string | null,"document_date"?: string,"document_number"?: string | null,"document_status"?: Database["public"]['Enums']["document_status"],"document_type"?: Database["public"]['Enums']["document_type"],"due_date"?: string | null,"einvoice"?: Json | null,"file_url"?: string | null,"goods_amount"?: number | null,"id"?: string,"marketplace_order_id"?: string | null,"matched_at"?: string | null,"notes"?: string | null,"organization_id"?: string,"other_amount"?: number | null,"purchase_order_id"?: string | null,"reading_coverage"?: string | null,"reading_detail"?: Json | null,"storage_path"?: string | null,"subtotal_amount"?: number | null,"supplier_id"?: string | null,"supplier_read"?: Json | null,"tax_amount"?: number | null,"total_amount"?: number | null,"transport_amount"?: number | null,"twin_document_id"?: string | null,"twin_relation"?: string | null,"updated_at"?: string,"uploaded_by_org_id"?: string | null,"vat_check"?: Json | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "commercial_documents_marketplace_order_id_fkey"
      columns: ["marketplace_order_id"]
isOneToOne: false
      referencedRelation: "marketplace_orders"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "commercial_documents_marketplace_order_id_fkey"
      columns: ["marketplace_order_id"]
isOneToOne: false
      referencedRelation: "v_marketplace_order_facts"
      referencedColumns: ["order_id"]
    },{
      foreignKeyName: "commercial_documents_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "commercial_documents_purchase_order_id_fkey"
      columns: ["purchase_order_id"]
isOneToOne: false
      referencedRelation: "purchase_orders"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "commercial_documents_purchase_order_id_fkey"
      columns: ["purchase_order_id"]
isOneToOne: false
      referencedRelation: "v_open_orders"
      referencedColumns: ["order_id"]
    },{
      foreignKeyName: "commercial_documents_purchase_order_id_fkey"
      columns: ["purchase_order_id"]
isOneToOne: false
      referencedRelation: "v_received_order_lines"
      referencedColumns: ["purchase_order_id"]
    },{
      foreignKeyName: "commercial_documents_supplier_id_fkey"
      columns: ["supplier_id"]
isOneToOne: false
      referencedRelation: "suppliers"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "commercial_documents_twin_document_id_fkey"
      columns: ["twin_document_id"]
isOneToOne: false
      referencedRelation: "commercial_documents"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "commercial_documents_twin_document_id_fkey"
      columns: ["twin_document_id"]
isOneToOne: false
      referencedRelation: "v_documents_attention"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "commercial_documents_uploaded_by_org_id_fkey"
      columns: ["uploaded_by_org_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    }
                  ]
                },"counter_counts": {
                  Row: {
                    "adjustment_movement_id": string | null,"balance_before": number,"business_date": string,"counted": number,"created_at": string,"difference": number,"id": string,"kept": number | null,"organization_id": string,"performed_by": string | null,"recipe_id": string,"request_key": string,"waste_movement_id": string | null,"wasted": number
                  }
                  ComputedFields: never
                  Insert: {
                    "adjustment_movement_id"?: string | null,"balance_before": number,"business_date": string,"counted": number,"created_at"?: string,"difference": number,"id"?: string,"kept"?: never,"organization_id": string,"performed_by"?: string | null,"recipe_id": string,"request_key": string,"waste_movement_id"?: string | null,"wasted": number
                  }
                  Update: {
                    "adjustment_movement_id"?: string | null,"balance_before"?: number,"business_date"?: string,"counted"?: number,"created_at"?: string,"difference"?: number,"id"?: string,"kept"?: never,"organization_id"?: string,"performed_by"?: string | null,"recipe_id"?: string,"request_key"?: string,"waste_movement_id"?: string | null,"wasted"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "counter_counts_adjustment_movement_id_fkey"
      columns: ["adjustment_movement_id"]
isOneToOne: false
      referencedRelation: "finished_goods_movements"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "counter_counts_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "counter_counts_recipe_id_fkey"
      columns: ["recipe_id"]
isOneToOne: false
      referencedRelation: "recipes"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "counter_counts_recipe_id_fkey"
      columns: ["recipe_id"]
isOneToOne: false
      referencedRelation: "v_recipe_costs"
      referencedColumns: ["recipe_id"]
    },{
      foreignKeyName: "counter_counts_recipe_id_fkey"
      columns: ["recipe_id"]
isOneToOne: false
      referencedRelation: "v_recipe_costs_with_source"
      referencedColumns: ["recipe_id"]
    },{
      foreignKeyName: "counter_counts_waste_movement_id_fkey"
      columns: ["waste_movement_id"]
isOneToOne: false
      referencedRelation: "finished_goods_movements"
      referencedColumns: ["id"]
    }
                  ]
                },"customer_order_items": {
                  Row: {
                    "customer_order_id": string,"description": string,"id": string,"notes": string | null,"quantity": number,"recipe_id": string | null,"sort_order": number,"unit_price": number | null
                  }
                  ComputedFields: never
                  Insert: {
                    "customer_order_id": string,"description": string,"id"?: string,"notes"?: string | null,"quantity": number,"recipe_id"?: string | null,"sort_order"?: number,"unit_price"?: number | null
                  }
                  Update: {
                    "customer_order_id"?: string,"description"?: string,"id"?: string,"notes"?: string | null,"quantity"?: number,"recipe_id"?: string | null,"sort_order"?: number,"unit_price"?: number | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "customer_order_items_customer_order_id_fkey"
      columns: ["customer_order_id"]
isOneToOne: false
      referencedRelation: "customer_orders"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "customer_order_items_customer_order_id_fkey"
      columns: ["customer_order_id"]
isOneToOne: false
      referencedRelation: "v_customer_orders_upcoming"
      referencedColumns: ["order_id"]
    },{
      foreignKeyName: "customer_order_items_recipe_id_fkey"
      columns: ["recipe_id"]
isOneToOne: false
      referencedRelation: "recipes"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "customer_order_items_recipe_id_fkey"
      columns: ["recipe_id"]
isOneToOne: false
      referencedRelation: "v_recipe_costs"
      referencedColumns: ["recipe_id"]
    },{
      foreignKeyName: "customer_order_items_recipe_id_fkey"
      columns: ["recipe_id"]
isOneToOne: false
      referencedRelation: "v_recipe_costs_with_source"
      referencedColumns: ["recipe_id"]
    }
                  ]
                },"customer_order_sales": {
                  Row: {
                    "created_at": string,"order_id": string,"organization_id": string,"payment_id": string | null,"sale_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"order_id": string,"organization_id": string,"payment_id"?: string | null,"sale_id": string
                  }
                  Update: {
                    "created_at"?: string,"order_id"?: string,"organization_id"?: string,"payment_id"?: string | null,"sale_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "customer_order_sales_order_id_fkey"
      columns: ["order_id"]
isOneToOne: false
      referencedRelation: "customer_orders"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "customer_order_sales_order_id_fkey"
      columns: ["order_id"]
isOneToOne: false
      referencedRelation: "v_customer_orders_upcoming"
      referencedColumns: ["order_id"]
    },{
      foreignKeyName: "customer_order_sales_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "customer_order_sales_payment_id_fkey"
      columns: ["payment_id"]
isOneToOne: true
      referencedRelation: "customer_payments"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "customer_order_sales_sale_id_fkey"
      columns: ["sale_id"]
isOneToOne: true
      referencedRelation: "sales"
      referencedColumns: ["id"]
    }
                  ]
                },"customer_orders": {
                  Row: {
                    "created_at": string,"created_by": string | null,"customer_email": string | null,"customer_name": string,"customer_phone": string | null,"deposit_paid": number | null,"id": string,"notes": string | null,"organization_id": string,"pickup_date": string,"pickup_time": string | null,"request_key": string | null,"status": Database["public"]['Enums']["customer_order_status"],"total_amount": number | null,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"created_by"?: string | null,"customer_email"?: string | null,"customer_name": string,"customer_phone"?: string | null,"deposit_paid"?: number | null,"id"?: string,"notes"?: string | null,"organization_id": string,"pickup_date": string,"pickup_time"?: string | null,"request_key"?: string | null,"status"?: Database["public"]['Enums']["customer_order_status"],"total_amount"?: number | null,"updated_at"?: string
                  }
                  Update: {
                    "created_at"?: string,"created_by"?: string | null,"customer_email"?: string | null,"customer_name"?: string,"customer_phone"?: string | null,"deposit_paid"?: number | null,"id"?: string,"notes"?: string | null,"organization_id"?: string,"pickup_date"?: string,"pickup_time"?: string | null,"request_key"?: string | null,"status"?: Database["public"]['Enums']["customer_order_status"],"total_amount"?: number | null,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "customer_orders_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    }
                  ]
                },"customer_payments": {
                  Row: {
                    "amount": number,"created_at": string,"created_by": string | null,"id": string,"kind": string,"order_id": string,"organization_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "amount": number,"created_at"?: string,"created_by"?: string | null,"id"?: string,"kind": string,"order_id": string,"organization_id": string
                  }
                  Update: {
                    "amount"?: number,"created_at"?: string,"created_by"?: string | null,"id"?: string,"kind"?: string,"order_id"?: string,"organization_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "customer_payments_order_id_fkey"
      columns: ["order_id"]
isOneToOne: false
      referencedRelation: "customer_orders"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "customer_payments_order_id_fkey"
      columns: ["order_id"]
isOneToOne: false
      referencedRelation: "v_customer_orders_upcoming"
      referencedColumns: ["order_id"]
    },{
      foreignKeyName: "customer_payments_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    }
                  ]
                },"customer_quotes": {
                  Row: {
                    "created_at": string,"created_by": string | null,"customer_email": string | null,"customer_name": string,"customer_phone": string | null,"deposit_requested": number,"id": string,"items": NonNullable<Json>,"notes": string | null,"number": number,"order_id": string | null,"organization_id": string,"photo_path": string | null,"pickup_date": string,"pickup_time": string | null,"plan_id": string | null,"plan_status": string | null,"revision": number,"status": string,"total_amount": number,"updated_at": string,"updated_by": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"created_by"?: string | null,"customer_email"?: string | null,"customer_name": string,"customer_phone"?: string | null,"deposit_requested"?: number,"id"?: string,"items": NonNullable<Json>,"notes"?: string | null,"number"?: never,"order_id"?: string | null,"organization_id": string,"photo_path"?: string | null,"pickup_date": string,"pickup_time"?: string | null,"plan_id"?: string | null,"plan_status"?: string | null,"revision"?: number,"status"?: string,"total_amount": number,"updated_at"?: string,"updated_by"?: string | null
                  }
                  Update: {
                    "created_at"?: string,"created_by"?: string | null,"customer_email"?: string | null,"customer_name"?: string,"customer_phone"?: string | null,"deposit_requested"?: number,"id"?: string,"items"?: NonNullable<Json>,"notes"?: string | null,"number"?: never,"order_id"?: string | null,"organization_id"?: string,"photo_path"?: string | null,"pickup_date"?: string,"pickup_time"?: string | null,"plan_id"?: string | null,"plan_status"?: string | null,"revision"?: number,"status"?: string,"total_amount"?: number,"updated_at"?: string,"updated_by"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "customer_quotes_order_id_fkey"
      columns: ["order_id"]
isOneToOne: true
      referencedRelation: "customer_orders"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "customer_quotes_order_id_fkey"
      columns: ["order_id"]
isOneToOne: true
      referencedRelation: "v_customer_orders_upcoming"
      referencedColumns: ["order_id"]
    },{
      foreignKeyName: "customer_quotes_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "customer_quotes_plan_id_fkey"
      columns: ["plan_id"]
isOneToOne: false
      referencedRelation: "production_plans"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "customer_quotes_plan_id_fkey"
      columns: ["plan_id"]
isOneToOne: false
      referencedRelation: "v_ingredient_requirements"
      referencedColumns: ["production_plan_id"]
    }
                  ]
                },"demand_observations": {
                  Row: {
                    "business_day": string,"gaps": NonNullable<Json>,"id": number,"organization_id": string,"recipe_id": string,"recorded_at": string,"recorded_by": string | null,"request_key": string,"state": string
                  }
                  ComputedFields: never
                  Insert: {
                    "business_day": string,"gaps": NonNullable<Json>,"id"?: never,"organization_id": string,"recipe_id": string,"recorded_at"?: string,"recorded_by"?: string | null,"request_key": string,"state": string
                  }
                  Update: {
                    "business_day"?: string,"gaps"?: NonNullable<Json>,"id"?: never,"organization_id"?: string,"recipe_id"?: string,"recorded_at"?: string,"recorded_by"?: string | null,"request_key"?: string,"state"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "demand_observations_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "demand_observations_recipe_id_fkey"
      columns: ["recipe_id"]
isOneToOne: false
      referencedRelation: "recipes"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "demand_observations_recipe_id_fkey"
      columns: ["recipe_id"]
isOneToOne: false
      referencedRelation: "v_recipe_costs"
      referencedColumns: ["recipe_id"]
    },{
      foreignKeyName: "demand_observations_recipe_id_fkey"
      columns: ["recipe_id"]
isOneToOne: false
      referencedRelation: "v_recipe_costs_with_source"
      referencedColumns: ["recipe_id"]
    }
                  ]
                },"document_anomalies": {
                  Row: {
                    "actual_value": string | null,"anomaly_type": string,"created_at": string,"description": string,"document_id": string,"expected_value": string | null,"id": string,"resolved": boolean,"resolved_at": string | null,"resolved_by": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "actual_value"?: string | null,"anomaly_type": string,"created_at"?: string,"description": string,"document_id": string,"expected_value"?: string | null,"id"?: string,"resolved"?: boolean,"resolved_at"?: string | null,"resolved_by"?: string | null
                  }
                  Update: {
                    "actual_value"?: string | null,"anomaly_type"?: string,"created_at"?: string,"description"?: string,"document_id"?: string,"expected_value"?: string | null,"id"?: string,"resolved"?: boolean,"resolved_at"?: string | null,"resolved_by"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "document_anomalies_document_id_fkey"
      columns: ["document_id"]
isOneToOne: false
      referencedRelation: "commercial_documents"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "document_anomalies_document_id_fkey"
      columns: ["document_id"]
isOneToOne: false
      referencedRelation: "v_documents_attention"
      referencedColumns: ["id"]
    }
                  ]
                },"document_line_items": {
                  Row: {
                    "code": string | null,"created_at": string,"description": string,"discount": string | null,"doc_quantity": number | null,"doc_unit": string | null,"document_id": string,"expiry_read": string | null,"expiry_unreadable": boolean,"id": string,"ingredient_product_id": string | null,"line_total": number | null,"list_price": number | null,"lots_read": Json | null,"matched_at": string | null,"normalized_price": number | null,"normalized_unit": Database["public"]['Enums']["unit_of_measure"] | null,"order_line_item_id": string | null,"position": number | null,"price_status": string | null,"price_unit": string | null,"price_variance": number | null,"quantity": number | null,"quantity_variance": number | null,"receipt_line_id": string | null,"source": string,"unit": Database["public"]['Enums']["unit_of_measure"] | null,"unit_price": number | null,"vat_nature": string | null,"vat_rate": number | null
                  }
                  ComputedFields: never
                  Insert: {
                    "code"?: string | null,"created_at"?: string,"description": string,"discount"?: string | null,"doc_quantity"?: number | null,"doc_unit"?: string | null,"document_id": string,"expiry_read"?: string | null,"expiry_unreadable"?: boolean,"id"?: string,"ingredient_product_id"?: string | null,"line_total"?: number | null,"list_price"?: number | null,"lots_read"?: Json | null,"matched_at"?: string | null,"normalized_price"?: number | null,"normalized_unit"?: Database["public"]['Enums']["unit_of_measure"] | null,"order_line_item_id"?: string | null,"position"?: number | null,"price_status"?: string | null,"price_unit"?: string | null,"price_variance"?: number | null,"quantity"?: number | null,"quantity_variance"?: number | null,"receipt_line_id"?: string | null,"source"?: string,"unit"?: Database["public"]['Enums']["unit_of_measure"] | null,"unit_price"?: number | null,"vat_nature"?: string | null,"vat_rate"?: number | null
                  }
                  Update: {
                    "code"?: string | null,"created_at"?: string,"description"?: string,"discount"?: string | null,"doc_quantity"?: number | null,"doc_unit"?: string | null,"document_id"?: string,"expiry_read"?: string | null,"expiry_unreadable"?: boolean,"id"?: string,"ingredient_product_id"?: string | null,"line_total"?: number | null,"list_price"?: number | null,"lots_read"?: Json | null,"matched_at"?: string | null,"normalized_price"?: number | null,"normalized_unit"?: Database["public"]['Enums']["unit_of_measure"] | null,"order_line_item_id"?: string | null,"position"?: number | null,"price_status"?: string | null,"price_unit"?: string | null,"price_variance"?: number | null,"quantity"?: number | null,"quantity_variance"?: number | null,"receipt_line_id"?: string | null,"source"?: string,"unit"?: Database["public"]['Enums']["unit_of_measure"] | null,"unit_price"?: number | null,"vat_nature"?: string | null,"vat_rate"?: number | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "document_line_items_document_id_fkey"
      columns: ["document_id"]
isOneToOne: false
      referencedRelation: "commercial_documents"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "document_line_items_document_id_fkey"
      columns: ["document_id"]
isOneToOne: false
      referencedRelation: "v_documents_attention"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "document_line_items_ingredient_product_id_fkey"
      columns: ["ingredient_product_id"]
isOneToOne: false
      referencedRelation: "ingredient_products"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "document_line_items_ingredient_product_id_fkey"
      columns: ["ingredient_product_id"]
isOneToOne: false
      referencedRelation: "v_ingredient_requirements"
      referencedColumns: ["ingredient_product_id"]
    },{
      foreignKeyName: "document_line_items_ingredient_product_id_fkey"
      columns: ["ingredient_product_id"]
isOneToOne: false
      referencedRelation: "v_preparation_inputs"
      referencedColumns: ["input_id"]
    },{
      foreignKeyName: "document_line_items_ingredient_product_id_fkey"
      columns: ["ingredient_product_id"]
isOneToOne: false
      referencedRelation: "v_price_heads"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "document_line_items_order_line_item_id_fkey"
      columns: ["order_line_item_id"]
isOneToOne: false
      referencedRelation: "order_line_items"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "document_line_items_receipt_line_id_fkey"
      columns: ["receipt_line_id"]
isOneToOne: false
      referencedRelation: "purchase_receipt_lines"
      referencedColumns: ["id"]
    }
                  ]
                },"document_vat_summary": {
                  Row: {
                    "created_at": string,"document_id": string,"exigibility": string | null,"id": string,"source": string,"tax_amount": number,"taxable_amount": number,"vat_nature": string | null,"vat_rate": number
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"document_id": string,"exigibility"?: string | null,"id"?: string,"source"?: string,"tax_amount": number,"taxable_amount": number,"vat_nature"?: string | null,"vat_rate": number
                  }
                  Update: {
                    "created_at"?: string,"document_id"?: string,"exigibility"?: string | null,"id"?: string,"source"?: string,"tax_amount"?: number,"taxable_amount"?: number,"vat_nature"?: string | null,"vat_rate"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "document_vat_summary_document_id_fkey"
      columns: ["document_id"]
isOneToOne: false
      referencedRelation: "commercial_documents"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "document_vat_summary_document_id_fkey"
      columns: ["document_id"]
isOneToOne: false
      referencedRelation: "v_documents_attention"
      referencedColumns: ["id"]
    }
                  ]
                },"expense_months": {
                  Row: {
                    "amounts": NonNullable<Json>,"created_at": string,"created_by": string,"estimated": boolean,"month": string,"organization_id": string,"regime": string | null,"revision": number
                  }
                  ComputedFields: never
                  Insert: {
                    "amounts": NonNullable<Json>,"created_at"?: string,"created_by": string,"estimated": boolean,"month": string,"organization_id": string,"regime"?: string | null,"revision": number
                  }
                  Update: {
                    "amounts"?: NonNullable<Json>,"created_at"?: string,"created_by"?: string,"estimated"?: boolean,"month"?: string,"organization_id"?: string,"regime"?: string | null,"revision"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "expense_months_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    }
                  ]
                },"finished_goods_levels": {
                  Row: {
                    "current_quantity": number,"organization_id": string,"recipe_id": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "current_quantity"?: number,"organization_id": string,"recipe_id": string,"updated_at"?: string
                  }
                  Update: {
                    "current_quantity"?: number,"organization_id"?: string,"recipe_id"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "finished_goods_levels_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "finished_goods_levels_recipe_id_fkey"
      columns: ["recipe_id"]
isOneToOne: false
      referencedRelation: "recipes"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "finished_goods_levels_recipe_id_fkey"
      columns: ["recipe_id"]
isOneToOne: false
      referencedRelation: "v_recipe_costs"
      referencedColumns: ["recipe_id"]
    },{
      foreignKeyName: "finished_goods_levels_recipe_id_fkey"
      columns: ["recipe_id"]
isOneToOne: false
      referencedRelation: "v_recipe_costs_with_source"
      referencedColumns: ["recipe_id"]
    }
                  ]
                },"finished_goods_movements": {
                  Row: {
                    "created_at": string,"id": string,"movement_type": string,"notes": string | null,"organization_id": string,"performed_by": string | null,"quantity_delta": number,"recipe_id": string,"reference_id": string | null,"reference_type": string | null,"request_key": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"id"?: string,"movement_type": string,"notes"?: string | null,"organization_id": string,"performed_by"?: string | null,"quantity_delta": number,"recipe_id": string,"reference_id"?: string | null,"reference_type"?: string | null,"request_key"?: string | null
                  }
                  Update: {
                    "created_at"?: string,"id"?: string,"movement_type"?: string,"notes"?: string | null,"organization_id"?: string,"performed_by"?: string | null,"quantity_delta"?: number,"recipe_id"?: string,"reference_id"?: string | null,"reference_type"?: string | null,"request_key"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "finished_goods_movements_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "finished_goods_movements_recipe_id_fkey"
      columns: ["recipe_id"]
isOneToOne: false
      referencedRelation: "recipes"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "finished_goods_movements_recipe_id_fkey"
      columns: ["recipe_id"]
isOneToOne: false
      referencedRelation: "v_recipe_costs"
      referencedColumns: ["recipe_id"]
    },{
      foreignKeyName: "finished_goods_movements_recipe_id_fkey"
      columns: ["recipe_id"]
isOneToOne: false
      referencedRelation: "v_recipe_costs_with_source"
      referencedColumns: ["recipe_id"]
    }
                  ]
                },"ingredient_batches": {
                  Row: {
                    "created_at": string,"expiry_date": string,"id": string,"ingredient_product_id": string,"is_active": boolean,"lot_number": string | null,"notes": string | null,"organization_id": string,"purchase_order_id": string | null,"quantity_received": number,"quantity_remaining": number,"receipt_line_id": string | null,"received_at": string,"supplier_id": string | null,"unit": Database["public"]['Enums']["unit_of_measure"]
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"expiry_date": string,"id"?: string,"ingredient_product_id": string,"is_active"?: boolean,"lot_number"?: string | null,"notes"?: string | null,"organization_id": string,"purchase_order_id"?: string | null,"quantity_received": number,"quantity_remaining": number,"receipt_line_id"?: string | null,"received_at"?: string,"supplier_id"?: string | null,"unit": Database["public"]['Enums']["unit_of_measure"]
                  }
                  Update: {
                    "created_at"?: string,"expiry_date"?: string,"id"?: string,"ingredient_product_id"?: string,"is_active"?: boolean,"lot_number"?: string | null,"notes"?: string | null,"organization_id"?: string,"purchase_order_id"?: string | null,"quantity_received"?: number,"quantity_remaining"?: number,"receipt_line_id"?: string | null,"received_at"?: string,"supplier_id"?: string | null,"unit"?: Database["public"]['Enums']["unit_of_measure"]
                  }
                  Relationships: [
                    {
      foreignKeyName: "ingredient_batches_ingredient_product_id_fkey"
      columns: ["ingredient_product_id"]
isOneToOne: false
      referencedRelation: "ingredient_products"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "ingredient_batches_ingredient_product_id_fkey"
      columns: ["ingredient_product_id"]
isOneToOne: false
      referencedRelation: "v_ingredient_requirements"
      referencedColumns: ["ingredient_product_id"]
    },{
      foreignKeyName: "ingredient_batches_ingredient_product_id_fkey"
      columns: ["ingredient_product_id"]
isOneToOne: false
      referencedRelation: "v_preparation_inputs"
      referencedColumns: ["input_id"]
    },{
      foreignKeyName: "ingredient_batches_ingredient_product_id_fkey"
      columns: ["ingredient_product_id"]
isOneToOne: false
      referencedRelation: "v_price_heads"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "ingredient_batches_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "ingredient_batches_purchase_order_id_fkey"
      columns: ["purchase_order_id"]
isOneToOne: false
      referencedRelation: "purchase_orders"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "ingredient_batches_purchase_order_id_fkey"
      columns: ["purchase_order_id"]
isOneToOne: false
      referencedRelation: "v_open_orders"
      referencedColumns: ["order_id"]
    },{
      foreignKeyName: "ingredient_batches_purchase_order_id_fkey"
      columns: ["purchase_order_id"]
isOneToOne: false
      referencedRelation: "v_received_order_lines"
      referencedColumns: ["purchase_order_id"]
    },{
      foreignKeyName: "ingredient_batches_receipt_line_id_fkey"
      columns: ["receipt_line_id"]
isOneToOne: false
      referencedRelation: "purchase_receipt_lines"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "ingredient_batches_supplier_id_fkey"
      columns: ["supplier_id"]
isOneToOne: false
      referencedRelation: "suppliers"
      referencedColumns: ["id"]
    }
                  ]
                },"ingredient_price_events": {
                  Row: {
                    "id": string,"ingredient_product_id": string,"notes": string | null,"organization_id": string,"recorded_at": string,"recorded_by": string | null,"seq": number,"source": Database["public"]['Enums']["ingredient_price_source"],"source_id": string | null,"unit": Database["public"]['Enums']["unit_of_measure"],"unit_price": number
                  }
                  ComputedFields: never
                  Insert: {
                    "id"?: string,"ingredient_product_id": string,"notes"?: string | null,"organization_id": string,"recorded_at"?: string,"recorded_by"?: string | null,"seq"?: never,"source": Database["public"]['Enums']["ingredient_price_source"],"source_id"?: string | null,"unit": Database["public"]['Enums']["unit_of_measure"],"unit_price": number
                  }
                  Update: {
                    "id"?: string,"ingredient_product_id"?: string,"notes"?: string | null,"organization_id"?: string,"recorded_at"?: string,"recorded_by"?: string | null,"seq"?: never,"source"?: Database["public"]['Enums']["ingredient_price_source"],"source_id"?: string | null,"unit"?: Database["public"]['Enums']["unit_of_measure"],"unit_price"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "ingredient_price_events_ingredient_same_org"
      columns: ["organization_id","ingredient_product_id"]
isOneToOne: false
      referencedRelation: "ingredient_products"
      referencedColumns: ["organization_id","id"]
    },{
      foreignKeyName: "ingredient_price_events_ingredient_same_org"
      columns: ["organization_id","ingredient_product_id"]
isOneToOne: false
      referencedRelation: "v_price_heads"
      referencedColumns: ["organization_id","id"]
    },{
      foreignKeyName: "ingredient_price_events_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    }
                  ]
                },"ingredient_products": {
                  Row: {
                    "barcode": string | null,"created_at": string,"id": string,"is_active": boolean,"name": string,"notes": string | null,"organization_id": string,"sku": string | null,"supplier_id": string | null,"unit": Database["public"]['Enums']["unit_of_measure"],"unit_price": number | null,"updated_at": string,"vat_rate": number | null
                  }
                  ComputedFields: never
                  Insert: {
                    "barcode"?: string | null,"created_at"?: string,"id"?: string,"is_active"?: boolean,"name": string,"notes"?: string | null,"organization_id": string,"sku"?: string | null,"supplier_id"?: string | null,"unit": Database["public"]['Enums']["unit_of_measure"],"unit_price"?: number | null,"updated_at"?: string,"vat_rate"?: number | null
                  }
                  Update: {
                    "barcode"?: string | null,"created_at"?: string,"id"?: string,"is_active"?: boolean,"name"?: string,"notes"?: string | null,"organization_id"?: string,"sku"?: string | null,"supplier_id"?: string | null,"unit"?: Database["public"]['Enums']["unit_of_measure"],"unit_price"?: number | null,"updated_at"?: string,"vat_rate"?: number | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "ingredient_products_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "ingredient_products_supplier_id_fkey"
      columns: ["supplier_id"]
isOneToOne: false
      referencedRelation: "suppliers"
      referencedColumns: ["id"]
    }
                  ]
                },"inventory_levels": {
                  Row: {
                    "current_quantity": number,"id": string,"ingredient_product_id": string,"last_updated_at": string,"min_threshold": number,"organization_id": string,"unit": Database["public"]['Enums']["unit_of_measure"]
                  }
                  ComputedFields: never
                  Insert: {
                    "current_quantity"?: number,"id"?: string,"ingredient_product_id": string,"last_updated_at"?: string,"min_threshold"?: number,"organization_id": string,"unit": Database["public"]['Enums']["unit_of_measure"]
                  }
                  Update: {
                    "current_quantity"?: number,"id"?: string,"ingredient_product_id"?: string,"last_updated_at"?: string,"min_threshold"?: number,"organization_id"?: string,"unit"?: Database["public"]['Enums']["unit_of_measure"]
                  }
                  Relationships: [
                    {
      foreignKeyName: "inventory_levels_ingredient_product_id_fkey"
      columns: ["ingredient_product_id"]
isOneToOne: false
      referencedRelation: "ingredient_products"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "inventory_levels_ingredient_product_id_fkey"
      columns: ["ingredient_product_id"]
isOneToOne: false
      referencedRelation: "v_ingredient_requirements"
      referencedColumns: ["ingredient_product_id"]
    },{
      foreignKeyName: "inventory_levels_ingredient_product_id_fkey"
      columns: ["ingredient_product_id"]
isOneToOne: false
      referencedRelation: "v_preparation_inputs"
      referencedColumns: ["input_id"]
    },{
      foreignKeyName: "inventory_levels_ingredient_product_id_fkey"
      columns: ["ingredient_product_id"]
isOneToOne: false
      referencedRelation: "v_price_heads"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "inventory_levels_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    }
                  ]
                },"inventory_lot_counts": {
                  Row: {
                    "balance": number,"counts": NonNullable<Json>,"created_at": string,"created_by": string,"id": string,"ingredient_product_id": string,"organization_id": string,"reason": string,"unit": Database["public"]['Enums']["unit_of_measure"]
                  }
                  ComputedFields: never
                  Insert: {
                    "balance": number,"counts": NonNullable<Json>,"created_at"?: string,"created_by": string,"id"?: string,"ingredient_product_id": string,"organization_id": string,"reason": string,"unit": Database["public"]['Enums']["unit_of_measure"]
                  }
                  Update: {
                    "balance"?: number,"counts"?: NonNullable<Json>,"created_at"?: string,"created_by"?: string,"id"?: string,"ingredient_product_id"?: string,"organization_id"?: string,"reason"?: string,"unit"?: Database["public"]['Enums']["unit_of_measure"]
                  }
                  Relationships: [
                    {
      foreignKeyName: "inventory_lot_counts_ingredient_product_id_fkey"
      columns: ["ingredient_product_id"]
isOneToOne: false
      referencedRelation: "ingredient_products"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "inventory_lot_counts_ingredient_product_id_fkey"
      columns: ["ingredient_product_id"]
isOneToOne: false
      referencedRelation: "v_ingredient_requirements"
      referencedColumns: ["ingredient_product_id"]
    },{
      foreignKeyName: "inventory_lot_counts_ingredient_product_id_fkey"
      columns: ["ingredient_product_id"]
isOneToOne: false
      referencedRelation: "v_preparation_inputs"
      referencedColumns: ["input_id"]
    },{
      foreignKeyName: "inventory_lot_counts_ingredient_product_id_fkey"
      columns: ["ingredient_product_id"]
isOneToOne: false
      referencedRelation: "v_price_heads"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "inventory_lot_counts_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    }
                  ]
                },"inventory_movement_lots": {
                  Row: {
                    "created_at": string,"id": string,"ingredient_batch_id": string,"inventory_movement_id": string,"organization_id": string,"quantity": number,"unit": Database["public"]['Enums']["unit_of_measure"]
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"id"?: string,"ingredient_batch_id": string,"inventory_movement_id": string,"organization_id": string,"quantity": number,"unit": Database["public"]['Enums']["unit_of_measure"]
                  }
                  Update: {
                    "created_at"?: string,"id"?: string,"ingredient_batch_id"?: string,"inventory_movement_id"?: string,"organization_id"?: string,"quantity"?: number,"unit"?: Database["public"]['Enums']["unit_of_measure"]
                  }
                  Relationships: [
                    {
      foreignKeyName: "inventory_movement_lots_ingredient_batch_id_fkey"
      columns: ["ingredient_batch_id"]
isOneToOne: false
      referencedRelation: "ingredient_batches"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "inventory_movement_lots_ingredient_batch_id_fkey"
      columns: ["ingredient_batch_id"]
isOneToOne: false
      referencedRelation: "v_expiring_batches"
      referencedColumns: ["batch_id"]
    },{
      foreignKeyName: "inventory_movement_lots_inventory_movement_id_fkey"
      columns: ["inventory_movement_id"]
isOneToOne: false
      referencedRelation: "inventory_movements"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "inventory_movement_lots_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    }
                  ]
                },"inventory_movements": {
                  Row: {
                    "created_at": string,"id": string,"ingredient_product_id": string,"movement_type": Database["public"]['Enums']["movement_type"],"notes": string | null,"organization_id": string,"performed_at": string,"performed_by": string | null,"qty_after": number | null,"qty_before": number | null,"quantity_delta": number,"receipt_line_id": string | null,"receipt_posting_id": string | null,"reference_id": string | null,"reference_type": string | null,"unit": Database["public"]['Enums']["unit_of_measure"]
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"id"?: string,"ingredient_product_id": string,"movement_type": Database["public"]['Enums']["movement_type"],"notes"?: string | null,"organization_id": string,"performed_at"?: string,"performed_by"?: string | null,"qty_after"?: number | null,"qty_before"?: number | null,"quantity_delta": number,"receipt_line_id"?: string | null,"receipt_posting_id"?: string | null,"reference_id"?: string | null,"reference_type"?: string | null,"unit": Database["public"]['Enums']["unit_of_measure"]
                  }
                  Update: {
                    "created_at"?: string,"id"?: string,"ingredient_product_id"?: string,"movement_type"?: Database["public"]['Enums']["movement_type"],"notes"?: string | null,"organization_id"?: string,"performed_at"?: string,"performed_by"?: string | null,"qty_after"?: number | null,"qty_before"?: number | null,"quantity_delta"?: number,"receipt_line_id"?: string | null,"receipt_posting_id"?: string | null,"reference_id"?: string | null,"reference_type"?: string | null,"unit"?: Database["public"]['Enums']["unit_of_measure"]
                  }
                  Relationships: [
                    {
      foreignKeyName: "inventory_movements_ingredient_product_id_fkey"
      columns: ["ingredient_product_id"]
isOneToOne: false
      referencedRelation: "ingredient_products"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "inventory_movements_ingredient_product_id_fkey"
      columns: ["ingredient_product_id"]
isOneToOne: false
      referencedRelation: "v_ingredient_requirements"
      referencedColumns: ["ingredient_product_id"]
    },{
      foreignKeyName: "inventory_movements_ingredient_product_id_fkey"
      columns: ["ingredient_product_id"]
isOneToOne: false
      referencedRelation: "v_preparation_inputs"
      referencedColumns: ["input_id"]
    },{
      foreignKeyName: "inventory_movements_ingredient_product_id_fkey"
      columns: ["ingredient_product_id"]
isOneToOne: false
      referencedRelation: "v_price_heads"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "inventory_movements_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "inventory_movements_receipt_line_id_fkey"
      columns: ["receipt_line_id"]
isOneToOne: false
      referencedRelation: "purchase_receipt_lines"
      referencedColumns: ["id"]
    }
                  ]
                },"marketplace_order_lines": {
                  Row: {
                    "catalog_item_id": string | null,"id": string,"name_snapshot": string,"order_id": string,"quantity": number,"sku_snapshot": string | null,"sort_order": number,"unit": Database["public"]['Enums']["unit_of_measure"],"unit_price_snapshot": number | null
                  }
                  ComputedFields: never
                  Insert: {
                    "catalog_item_id"?: string | null,"id"?: string,"name_snapshot": string,"order_id": string,"quantity": number,"sku_snapshot"?: string | null,"sort_order"?: number,"unit": Database["public"]['Enums']["unit_of_measure"],"unit_price_snapshot"?: number | null
                  }
                  Update: {
                    "catalog_item_id"?: string | null,"id"?: string,"name_snapshot"?: string,"order_id"?: string,"quantity"?: number,"sku_snapshot"?: string | null,"sort_order"?: number,"unit"?: Database["public"]['Enums']["unit_of_measure"],"unit_price_snapshot"?: number | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "marketplace_order_lines_catalog_item_id_fkey"
      columns: ["catalog_item_id"]
isOneToOne: false
      referencedRelation: "supplier_catalog_items"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "marketplace_order_lines_order_id_fkey"
      columns: ["order_id"]
isOneToOne: false
      referencedRelation: "marketplace_orders"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "marketplace_order_lines_order_id_fkey"
      columns: ["order_id"]
isOneToOne: false
      referencedRelation: "v_marketplace_order_facts"
      referencedColumns: ["order_id"]
    }
                  ]
                },"marketplace_order_status_history": {
                  Row: {
                    "changed_by": string | null,"changed_by_org_id": string | null,"created_at": string,"from_status": Database["public"]['Enums']["marketplace_order_status"] | null,"id": string,"note": string | null,"order_id": string,"to_status": Database["public"]['Enums']["marketplace_order_status"]
                  }
                  ComputedFields: never
                  Insert: {
                    "changed_by"?: string | null,"changed_by_org_id"?: string | null,"created_at"?: string,"from_status"?: Database["public"]['Enums']["marketplace_order_status"] | null,"id"?: string,"note"?: string | null,"order_id": string,"to_status": Database["public"]['Enums']["marketplace_order_status"]
                  }
                  Update: {
                    "changed_by"?: string | null,"changed_by_org_id"?: string | null,"created_at"?: string,"from_status"?: Database["public"]['Enums']["marketplace_order_status"] | null,"id"?: string,"note"?: string | null,"order_id"?: string,"to_status"?: Database["public"]['Enums']["marketplace_order_status"]
                  }
                  Relationships: [
                    {
      foreignKeyName: "marketplace_order_status_history_changed_by_org_id_fkey"
      columns: ["changed_by_org_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "marketplace_order_status_history_order_id_fkey"
      columns: ["order_id"]
isOneToOne: false
      referencedRelation: "marketplace_orders"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "marketplace_order_status_history_order_id_fkey"
      columns: ["order_id"]
isOneToOne: false
      referencedRelation: "v_marketplace_order_facts"
      referencedColumns: ["order_id"]
    }
                  ]
                },"marketplace_orders": {
                  Row: {
                    "accepted_at": string | null,"cancelled_at": string | null,"connection_id": string,"created_at": string,"created_by": string | null,"customer_org_id": string,"delivered_at": string | null,"id": string,"idempotency_key": string | null,"notes": string | null,"shipped_at": string | null,"status": Database["public"]['Enums']["marketplace_order_status"],"submitted_at": string | null,"supplier_org_id": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "accepted_at"?: string | null,"cancelled_at"?: string | null,"connection_id": string,"created_at"?: string,"created_by"?: string | null,"customer_org_id": string,"delivered_at"?: string | null,"id"?: string,"idempotency_key"?: string | null,"notes"?: string | null,"shipped_at"?: string | null,"status"?: Database["public"]['Enums']["marketplace_order_status"],"submitted_at"?: string | null,"supplier_org_id": string,"updated_at"?: string
                  }
                  Update: {
                    "accepted_at"?: string | null,"cancelled_at"?: string | null,"connection_id"?: string,"created_at"?: string,"created_by"?: string | null,"customer_org_id"?: string,"delivered_at"?: string | null,"id"?: string,"idempotency_key"?: string | null,"notes"?: string | null,"shipped_at"?: string | null,"status"?: Database["public"]['Enums']["marketplace_order_status"],"submitted_at"?: string | null,"supplier_org_id"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "marketplace_orders_connection_id_fkey"
      columns: ["connection_id"]
isOneToOne: false
      referencedRelation: "supplier_customer_connections"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "marketplace_orders_customer_org_id_fkey"
      columns: ["customer_org_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "marketplace_orders_supplier_org_id_fkey"
      columns: ["supplier_org_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    }
                  ]
                },"notifications": {
                  Row: {
                    "created_at": string,"dedup_key": string | null,"href": string | null,"id": string,"message": string | null,"organization_id": string,"read": boolean,"title": string,"type": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"dedup_key"?: string | null,"href"?: string | null,"id"?: string,"message"?: string | null,"organization_id": string,"read"?: boolean,"title": string,"type"?: string
                  }
                  Update: {
                    "created_at"?: string,"dedup_key"?: string | null,"href"?: string | null,"id"?: string,"message"?: string | null,"organization_id"?: string,"read"?: boolean,"title"?: string,"type"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "notifications_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    }
                  ]
                },"order_line_items": {
                  Row: {
                    "id": string,"ingredient_product_id": string,"marketplace_order_line_id": string | null,"notes": string | null,"purchase_order_id": string,"quantity_ordered": number,"quantity_received": number | null,"unit": Database["public"]['Enums']["unit_of_measure"],"unit_price_snapshot": number | null
                  }
                  ComputedFields: never
                  Insert: {
                    "id"?: string,"ingredient_product_id": string,"marketplace_order_line_id"?: string | null,"notes"?: string | null,"purchase_order_id": string,"quantity_ordered": number,"quantity_received"?: number | null,"unit": Database["public"]['Enums']["unit_of_measure"],"unit_price_snapshot"?: number | null
                  }
                  Update: {
                    "id"?: string,"ingredient_product_id"?: string,"marketplace_order_line_id"?: string | null,"notes"?: string | null,"purchase_order_id"?: string,"quantity_ordered"?: number,"quantity_received"?: number | null,"unit"?: Database["public"]['Enums']["unit_of_measure"],"unit_price_snapshot"?: number | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "order_line_items_ingredient_product_id_fkey"
      columns: ["ingredient_product_id"]
isOneToOne: false
      referencedRelation: "ingredient_products"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "order_line_items_ingredient_product_id_fkey"
      columns: ["ingredient_product_id"]
isOneToOne: false
      referencedRelation: "v_ingredient_requirements"
      referencedColumns: ["ingredient_product_id"]
    },{
      foreignKeyName: "order_line_items_ingredient_product_id_fkey"
      columns: ["ingredient_product_id"]
isOneToOne: false
      referencedRelation: "v_preparation_inputs"
      referencedColumns: ["input_id"]
    },{
      foreignKeyName: "order_line_items_ingredient_product_id_fkey"
      columns: ["ingredient_product_id"]
isOneToOne: false
      referencedRelation: "v_price_heads"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "order_line_items_marketplace_order_line_id_fkey"
      columns: ["marketplace_order_line_id"]
isOneToOne: true
      referencedRelation: "marketplace_order_lines"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "order_line_items_purchase_order_id_fkey"
      columns: ["purchase_order_id"]
isOneToOne: false
      referencedRelation: "purchase_orders"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "order_line_items_purchase_order_id_fkey"
      columns: ["purchase_order_id"]
isOneToOne: false
      referencedRelation: "v_open_orders"
      referencedColumns: ["order_id"]
    },{
      foreignKeyName: "order_line_items_purchase_order_id_fkey"
      columns: ["purchase_order_id"]
isOneToOne: false
      referencedRelation: "v_received_order_lines"
      referencedColumns: ["purchase_order_id"]
    }
                  ]
                },"order_status_history": {
                  Row: {
                    "changed_at": string,"changed_by": string | null,"from_status": Database["public"]['Enums']["order_status"] | null,"id": string,"notes": string | null,"purchase_order_id": string,"to_status": Database["public"]['Enums']["order_status"]
                  }
                  ComputedFields: never
                  Insert: {
                    "changed_at"?: string,"changed_by"?: string | null,"from_status"?: Database["public"]['Enums']["order_status"] | null,"id"?: string,"notes"?: string | null,"purchase_order_id": string,"to_status": Database["public"]['Enums']["order_status"]
                  }
                  Update: {
                    "changed_at"?: string,"changed_by"?: string | null,"from_status"?: Database["public"]['Enums']["order_status"] | null,"id"?: string,"notes"?: string | null,"purchase_order_id"?: string,"to_status"?: Database["public"]['Enums']["order_status"]
                  }
                  Relationships: [
                    {
      foreignKeyName: "order_status_history_purchase_order_id_fkey"
      columns: ["purchase_order_id"]
isOneToOne: false
      referencedRelation: "purchase_orders"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "order_status_history_purchase_order_id_fkey"
      columns: ["purchase_order_id"]
isOneToOne: false
      referencedRelation: "v_open_orders"
      referencedColumns: ["order_id"]
    },{
      foreignKeyName: "order_status_history_purchase_order_id_fkey"
      columns: ["purchase_order_id"]
isOneToOne: false
      referencedRelation: "v_received_order_lines"
      referencedColumns: ["purchase_order_id"]
    }
                  ]
                },"org_invites": {
                  Row: {
                    "accepted_at": string | null,"accepted_by": string | null,"created_at": string,"email": string,"expires_at": string,"id": string,"invited_by": string | null,"organization_id": string,"revoked_at": string | null,"revoked_by": string | null,"role": Database["public"]['Enums']["org_role"],"status": string,"token_hash": string
                  }
                  ComputedFields: never
                  Insert: {
                    "accepted_at"?: string | null,"accepted_by"?: string | null,"created_at"?: string,"email": string,"expires_at": string,"id"?: string,"invited_by"?: string | null,"organization_id": string,"revoked_at"?: string | null,"revoked_by"?: string | null,"role": Database["public"]['Enums']["org_role"],"status"?: string,"token_hash": string
                  }
                  Update: {
                    "accepted_at"?: string | null,"accepted_by"?: string | null,"created_at"?: string,"email"?: string,"expires_at"?: string,"id"?: string,"invited_by"?: string | null,"organization_id"?: string,"revoked_at"?: string | null,"revoked_by"?: string | null,"role"?: Database["public"]['Enums']["org_role"],"status"?: string,"token_hash"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "org_invites_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    }
                  ]
                },"org_members": {
                  Row: {
                    "created_at": string,"id": string,"organization_id": string,"role": Database["public"]['Enums']["org_role"],"user_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"id"?: string,"organization_id": string,"role"?: Database["public"]['Enums']["org_role"],"user_id": string
                  }
                  Update: {
                    "created_at"?: string,"id"?: string,"organization_id"?: string,"role"?: Database["public"]['Enums']["org_role"],"user_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "org_members_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    }
                  ]
                },"organizations": {
                  Row: {
                    "account_type": Database["public"]['Enums']["account_type"],"billing_eligible": boolean,"city": string | null,"created_at": string,"email": string | null,"fiscal_data_source": string | null,"id": string,"legal_form": string | null,"legal_name": string | null,"name": string,"sales_regime": string,"sales_regime_since": string | null,"slug": string,"updated_at": string,"vat_country": string,"vat_number": string | null,"vat_regime": string | null,"vat_validated_at": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "account_type"?: Database["public"]['Enums']["account_type"],"billing_eligible"?: boolean,"city"?: string | null,"created_at"?: string,"email"?: string | null,"fiscal_data_source"?: string | null,"id"?: string,"legal_form"?: string | null,"legal_name"?: string | null,"name": string,"sales_regime"?: string,"sales_regime_since"?: string | null,"slug": string,"updated_at"?: string,"vat_country"?: string,"vat_number"?: string | null,"vat_regime"?: string | null,"vat_validated_at"?: string | null
                  }
                  Update: {
                    "account_type"?: Database["public"]['Enums']["account_type"],"billing_eligible"?: boolean,"city"?: string | null,"created_at"?: string,"email"?: string | null,"fiscal_data_source"?: string | null,"id"?: string,"legal_form"?: string | null,"legal_name"?: string | null,"name"?: string,"sales_regime"?: string,"sales_regime_since"?: string | null,"slug"?: string,"updated_at"?: string,"vat_country"?: string,"vat_number"?: string | null,"vat_regime"?: string | null,"vat_validated_at"?: string | null
                  }
                  Relationships: [
                    
                  ]
                },"pos_configs": {
                  Row: {
                    "api_key_encrypted": string | null,"created_at": string,"id": string,"is_active": boolean,"merchant_code": string | null,"organization_id": string,"provider": string,"secret_scheme": string,"secret_version": number,"store_id": string | null,"verified_at": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "api_key_encrypted"?: string | null,"created_at"?: string,"id"?: string,"is_active"?: boolean,"merchant_code"?: string | null,"organization_id": string,"provider": string,"secret_scheme"?: string,"secret_version"?: number,"store_id"?: string | null,"verified_at"?: string | null
                  }
                  Update: {
                    "api_key_encrypted"?: string | null,"created_at"?: string,"id"?: string,"is_active"?: boolean,"merchant_code"?: string | null,"organization_id"?: string,"provider"?: string,"secret_scheme"?: string,"secret_version"?: number,"store_id"?: string | null,"verified_at"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "pos_configs_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    }
                  ]
                },"pos_day_closures": {
                  Row: {
                    "business_day": string,"external_store_id": string,"first_receipt": string | null,"id": string,"last_receipt": string | null,"organization_id": string,"provider": string,"raw_payload": NonNullable<Json>,"receipts_count": number,"received_at": string,"total_cents": number | null
                  }
                  ComputedFields: never
                  Insert: {
                    "business_day": string,"external_store_id"?: string,"first_receipt"?: string | null,"id"?: string,"last_receipt"?: string | null,"organization_id": string,"provider": string,"raw_payload"?: NonNullable<Json>,"receipts_count": number,"received_at"?: string,"total_cents"?: number | null
                  }
                  Update: {
                    "business_day"?: string,"external_store_id"?: string,"first_receipt"?: string | null,"id"?: string,"last_receipt"?: string | null,"organization_id"?: string,"provider"?: string,"raw_payload"?: NonNullable<Json>,"receipts_count"?: number,"received_at"?: string,"total_cents"?: number | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "pos_day_closures_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    }
                  ]
                },"pos_events": {
                  Row: {
                    "conflict_at": string | null,"conflicting_payload": Json | null,"error_text": string | null,"event_type": string,"external_receipt_id": string,"external_store_id": string,"id": string,"organization_id": string,"processed_at": string | null,"provider": string,"raw_payload": NonNullable<Json>,"received_at": string,"sale_id": string | null,"status": string,"unlinked": Json | null
                  }
                  ComputedFields: never
                  Insert: {
                    "conflict_at"?: string | null,"conflicting_payload"?: Json | null,"error_text"?: string | null,"event_type"?: string,"external_receipt_id": string,"external_store_id"?: string,"id"?: string,"organization_id": string,"processed_at"?: string | null,"provider": string,"raw_payload": NonNullable<Json>,"received_at"?: string,"sale_id"?: string | null,"status"?: string,"unlinked"?: Json | null
                  }
                  Update: {
                    "conflict_at"?: string | null,"conflicting_payload"?: Json | null,"error_text"?: string | null,"event_type"?: string,"external_receipt_id"?: string,"external_store_id"?: string,"id"?: string,"organization_id"?: string,"processed_at"?: string | null,"provider"?: string,"raw_payload"?: NonNullable<Json>,"received_at"?: string,"sale_id"?: string | null,"status"?: string,"unlinked"?: Json | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "pos_events_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "pos_events_sale_id_fkey"
      columns: ["sale_id"]
isOneToOne: false
      referencedRelation: "sales"
      referencedColumns: ["id"]
    }
                  ]
                },"preparation_runs": {
                  Row: {
                    "batch_id": string,"created_at": string,"created_by": string,"doses": number,"id": string,"movement_id": string,"organization_id": string,"quantity": number,"recipe_id": string,"report": NonNullable<Json>,"unit_cost": number | null
                  }
                  ComputedFields: never
                  Insert: {
                    "batch_id": string,"created_at"?: string,"created_by": string,"doses": number,"id": string,"movement_id": string,"organization_id": string,"quantity": number,"recipe_id": string,"report": NonNullable<Json>,"unit_cost"?: number | null
                  }
                  Update: {
                    "batch_id"?: string,"created_at"?: string,"created_by"?: string,"doses"?: number,"id"?: string,"movement_id"?: string,"organization_id"?: string,"quantity"?: number,"recipe_id"?: string,"report"?: NonNullable<Json>,"unit_cost"?: number | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "preparation_runs_batch_id_fkey"
      columns: ["batch_id"]
isOneToOne: true
      referencedRelation: "ingredient_batches"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "preparation_runs_batch_id_fkey"
      columns: ["batch_id"]
isOneToOne: true
      referencedRelation: "v_expiring_batches"
      referencedColumns: ["batch_id"]
    },{
      foreignKeyName: "preparation_runs_movement_id_fkey"
      columns: ["movement_id"]
isOneToOne: true
      referencedRelation: "inventory_movements"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "preparation_runs_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "preparation_runs_recipe_id_fkey"
      columns: ["recipe_id"]
isOneToOne: false
      referencedRelation: "preparations"
      referencedColumns: ["recipe_id"]
    },{
      foreignKeyName: "preparation_runs_recipe_id_fkey"
      columns: ["recipe_id"]
isOneToOne: false
      referencedRelation: "v_preparations"
      referencedColumns: ["recipe_id"]
    }
                  ]
                },"preparations": {
                  Row: {
                    "expiry_days": number,"organization_id": string,"product_id": string,"recipe_id": string,"yield_per_batch": number
                  }
                  ComputedFields: never
                  Insert: {
                    "expiry_days": number,"organization_id": string,"product_id": string,"recipe_id": string,"yield_per_batch": number
                  }
                  Update: {
                    "expiry_days"?: number,"organization_id"?: string,"product_id"?: string,"recipe_id"?: string,"yield_per_batch"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "preparations_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "preparations_product_id_fkey"
      columns: ["product_id"]
isOneToOne: true
      referencedRelation: "ingredient_products"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "preparations_product_id_fkey"
      columns: ["product_id"]
isOneToOne: true
      referencedRelation: "v_ingredient_requirements"
      referencedColumns: ["ingredient_product_id"]
    },{
      foreignKeyName: "preparations_product_id_fkey"
      columns: ["product_id"]
isOneToOne: true
      referencedRelation: "v_preparation_inputs"
      referencedColumns: ["input_id"]
    },{
      foreignKeyName: "preparations_product_id_fkey"
      columns: ["product_id"]
isOneToOne: true
      referencedRelation: "v_price_heads"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "preparations_recipe_id_fkey"
      columns: ["recipe_id"]
isOneToOne: true
      referencedRelation: "recipes"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "preparations_recipe_id_fkey"
      columns: ["recipe_id"]
isOneToOne: true
      referencedRelation: "v_recipe_costs"
      referencedColumns: ["recipe_id"]
    },{
      foreignKeyName: "preparations_recipe_id_fkey"
      columns: ["recipe_id"]
isOneToOne: true
      referencedRelation: "v_recipe_costs_with_source"
      referencedColumns: ["recipe_id"]
    }
                  ]
                },"product_mappings": {
                  Row: {
                    "created_at": string,"created_by": string | null,"external_product_ref": string,"id": string,"organization_id": string,"portions_per_unit": number,"pos_item_name": string | null,"recipe_id": string,"source": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"created_by"?: string | null,"external_product_ref": string,"id"?: string,"organization_id": string,"portions_per_unit"?: number,"pos_item_name"?: string | null,"recipe_id": string,"source": string
                  }
                  Update: {
                    "created_at"?: string,"created_by"?: string | null,"external_product_ref"?: string,"id"?: string,"organization_id"?: string,"portions_per_unit"?: number,"pos_item_name"?: string | null,"recipe_id"?: string,"source"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "product_mappings_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "product_mappings_recipe_id_fkey"
      columns: ["recipe_id"]
isOneToOne: false
      referencedRelation: "recipes"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "product_mappings_recipe_id_fkey"
      columns: ["recipe_id"]
isOneToOne: false
      referencedRelation: "v_recipe_costs"
      referencedColumns: ["recipe_id"]
    },{
      foreignKeyName: "product_mappings_recipe_id_fkey"
      columns: ["recipe_id"]
isOneToOne: false
      referencedRelation: "v_recipe_costs_with_source"
      referencedColumns: ["recipe_id"]
    }
                  ]
                },"production_batch_ingredients": {
                  Row: {
                    "id": string,"ingredient_batch_id": string,"ingredient_product_id": string,"inventory_movement_id": string | null,"organization_id": string,"preparation_run_id": string | null,"production_plan_id": string | null,"quantity_used": number,"unit": Database["public"]['Enums']["unit_of_measure"],"used_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "id"?: string,"ingredient_batch_id": string,"ingredient_product_id": string,"inventory_movement_id"?: string | null,"organization_id": string,"preparation_run_id"?: string | null,"production_plan_id"?: string | null,"quantity_used": number,"unit": Database["public"]['Enums']["unit_of_measure"],"used_at"?: string
                  }
                  Update: {
                    "id"?: string,"ingredient_batch_id"?: string,"ingredient_product_id"?: string,"inventory_movement_id"?: string | null,"organization_id"?: string,"preparation_run_id"?: string | null,"production_plan_id"?: string | null,"quantity_used"?: number,"unit"?: Database["public"]['Enums']["unit_of_measure"],"used_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "production_batch_ingredients_ingredient_batch_id_fkey"
      columns: ["ingredient_batch_id"]
isOneToOne: false
      referencedRelation: "ingredient_batches"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "production_batch_ingredients_ingredient_batch_id_fkey"
      columns: ["ingredient_batch_id"]
isOneToOne: false
      referencedRelation: "v_expiring_batches"
      referencedColumns: ["batch_id"]
    },{
      foreignKeyName: "production_batch_ingredients_ingredient_product_id_fkey"
      columns: ["ingredient_product_id"]
isOneToOne: false
      referencedRelation: "ingredient_products"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "production_batch_ingredients_ingredient_product_id_fkey"
      columns: ["ingredient_product_id"]
isOneToOne: false
      referencedRelation: "v_ingredient_requirements"
      referencedColumns: ["ingredient_product_id"]
    },{
      foreignKeyName: "production_batch_ingredients_ingredient_product_id_fkey"
      columns: ["ingredient_product_id"]
isOneToOne: false
      referencedRelation: "v_preparation_inputs"
      referencedColumns: ["input_id"]
    },{
      foreignKeyName: "production_batch_ingredients_ingredient_product_id_fkey"
      columns: ["ingredient_product_id"]
isOneToOne: false
      referencedRelation: "v_price_heads"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "production_batch_ingredients_inventory_movement_id_fkey"
      columns: ["inventory_movement_id"]
isOneToOne: false
      referencedRelation: "inventory_movements"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "production_batch_ingredients_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "production_batch_ingredients_preparation_run_id_fkey"
      columns: ["preparation_run_id"]
isOneToOne: false
      referencedRelation: "preparation_runs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "production_batch_ingredients_production_plan_id_fkey"
      columns: ["production_plan_id"]
isOneToOne: false
      referencedRelation: "production_plans"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "production_batch_ingredients_production_plan_id_fkey"
      columns: ["production_plan_id"]
isOneToOne: false
      referencedRelation: "v_ingredient_requirements"
      referencedColumns: ["production_plan_id"]
    }
                  ]
                },"production_plan_items": {
                  Row: {
                    "batch_count": number,"id": string,"notes": string | null,"planned_recipe": Json | null,"posted_batch_count": number,"production_plan_id": string,"recipe_id": string,"sort_order": number
                  }
                  ComputedFields: never
                  Insert: {
                    "batch_count": number,"id"?: string,"notes"?: string | null,"planned_recipe"?: Json | null,"posted_batch_count"?: number,"production_plan_id": string,"recipe_id": string,"sort_order"?: number
                  }
                  Update: {
                    "batch_count"?: number,"id"?: string,"notes"?: string | null,"planned_recipe"?: Json | null,"posted_batch_count"?: number,"production_plan_id"?: string,"recipe_id"?: string,"sort_order"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "production_plan_items_production_plan_id_fkey"
      columns: ["production_plan_id"]
isOneToOne: false
      referencedRelation: "production_plans"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "production_plan_items_production_plan_id_fkey"
      columns: ["production_plan_id"]
isOneToOne: false
      referencedRelation: "v_ingredient_requirements"
      referencedColumns: ["production_plan_id"]
    },{
      foreignKeyName: "production_plan_items_recipe_id_fkey"
      columns: ["recipe_id"]
isOneToOne: false
      referencedRelation: "recipes"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "production_plan_items_recipe_id_fkey"
      columns: ["recipe_id"]
isOneToOne: false
      referencedRelation: "v_recipe_costs"
      referencedColumns: ["recipe_id"]
    },{
      foreignKeyName: "production_plan_items_recipe_id_fkey"
      columns: ["recipe_id"]
isOneToOne: false
      referencedRelation: "v_recipe_costs_with_source"
      referencedColumns: ["recipe_id"]
    }
                  ]
                },"production_plans": {
                  Row: {
                    "completed_at": string | null,"completion_report": Json | null,"created_at": string,"created_by": string | null,"id": string,"notes": string | null,"organization_id": string,"plan_date": string,"request_key": string | null,"status": Database["public"]['Enums']["plan_status"],"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "completed_at"?: string | null,"completion_report"?: Json | null,"created_at"?: string,"created_by"?: string | null,"id"?: string,"notes"?: string | null,"organization_id": string,"plan_date": string,"request_key"?: string | null,"status"?: Database["public"]['Enums']["plan_status"],"updated_at"?: string
                  }
                  Update: {
                    "completed_at"?: string | null,"completion_report"?: Json | null,"created_at"?: string,"created_by"?: string | null,"id"?: string,"notes"?: string | null,"organization_id"?: string,"plan_date"?: string,"request_key"?: string | null,"status"?: Database["public"]['Enums']["plan_status"],"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "production_plans_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    }
                  ]
                },"production_quick_reports": {
                  Row: {
                    "id": number,"plan_id": string,"report": NonNullable<Json>
                  }
                  ComputedFields: never
                  Insert: {
                    "id"?: never,"plan_id": string,"report": NonNullable<Json>
                  }
                  Update: {
                    "id"?: never,"plan_id"?: string,"report"?: NonNullable<Json>
                  }
                  Relationships: [
                    {
      foreignKeyName: "production_quick_reports_plan_id_fkey"
      columns: ["plan_id"]
isOneToOne: false
      referencedRelation: "production_plans"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "production_quick_reports_plan_id_fkey"
      columns: ["plan_id"]
isOneToOne: false
      referencedRelation: "v_ingredient_requirements"
      referencedColumns: ["production_plan_id"]
    }
                  ]
                },"production_resources": {
                  Row: {
                    "capacity_loads": number | null,"created_at": string,"id": string,"kind": string,"name": string,"organization_id": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "capacity_loads"?: number | null,"created_at"?: string,"id"?: string,"kind"?: string,"name": string,"organization_id": string,"updated_at"?: string
                  }
                  Update: {
                    "capacity_loads"?: number | null,"created_at"?: string,"id"?: string,"kind"?: string,"name"?: string,"organization_id"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "production_resources_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    }
                  ]
                },"production_template_items": {
                  Row: {
                    "batch_count": number,"created_at": string,"id": string,"organization_id": string,"recipe_id": string,"sort_order": number,"weekday": number
                  }
                  ComputedFields: never
                  Insert: {
                    "batch_count": number,"created_at"?: string,"id"?: string,"organization_id": string,"recipe_id": string,"sort_order"?: number,"weekday": number
                  }
                  Update: {
                    "batch_count"?: number,"created_at"?: string,"id"?: string,"organization_id"?: string,"recipe_id"?: string,"sort_order"?: number,"weekday"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "production_template_items_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "production_template_items_recipe_id_fkey"
      columns: ["recipe_id"]
isOneToOne: false
      referencedRelation: "recipes"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "production_template_items_recipe_id_fkey"
      columns: ["recipe_id"]
isOneToOne: false
      referencedRelation: "v_recipe_costs"
      referencedColumns: ["recipe_id"]
    },{
      foreignKeyName: "production_template_items_recipe_id_fkey"
      columns: ["recipe_id"]
isOneToOne: false
      referencedRelation: "v_recipe_costs_with_source"
      referencedColumns: ["recipe_id"]
    }
                  ]
                },"production_usage_history": {
                  Row: {
                    "batches": number,"declared_output": number | null,"id": string,"organization_id": string,"performed_by": string,"plan_id": string | null,"posted_at": string,"recipe_id": string,"run_id": string | null,"usage_lines": NonNullable<Json>,"version_used": NonNullable<Json>
                  }
                  ComputedFields: never
                  Insert: {
                    "batches": number,"declared_output"?: number | null,"id"?: string,"organization_id": string,"performed_by": string,"plan_id"?: string | null,"posted_at"?: string,"recipe_id": string,"run_id"?: string | null,"usage_lines": NonNullable<Json>,"version_used": NonNullable<Json>
                  }
                  Update: {
                    "batches"?: number,"declared_output"?: number | null,"id"?: string,"organization_id"?: string,"performed_by"?: string,"plan_id"?: string | null,"posted_at"?: string,"recipe_id"?: string,"run_id"?: string | null,"usage_lines"?: NonNullable<Json>,"version_used"?: NonNullable<Json>
                  }
                  Relationships: [
                    {
      foreignKeyName: "production_usage_history_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    }
                  ]
                },"purchase_orders": {
                  Row: {
                    "created_at": string,"created_by": string | null,"dispatch_id": string | null,"dispatch_outcome": string | null,"email_message_id": string | null,"expected_date": string | null,"id": string,"marketplace_order_id": string | null,"notes": string | null,"order_date": string,"organization_id": string,"sent_at": string | null,"status": Database["public"]['Enums']["order_status"],"supplier_id": string,"total_amount": number | null,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"created_by"?: string | null,"dispatch_id"?: string | null,"dispatch_outcome"?: string | null,"email_message_id"?: string | null,"expected_date"?: string | null,"id"?: string,"marketplace_order_id"?: string | null,"notes"?: string | null,"order_date"?: string,"organization_id": string,"sent_at"?: string | null,"status"?: Database["public"]['Enums']["order_status"],"supplier_id": string,"total_amount"?: number | null,"updated_at"?: string
                  }
                  Update: {
                    "created_at"?: string,"created_by"?: string | null,"dispatch_id"?: string | null,"dispatch_outcome"?: string | null,"email_message_id"?: string | null,"expected_date"?: string | null,"id"?: string,"marketplace_order_id"?: string | null,"notes"?: string | null,"order_date"?: string,"organization_id"?: string,"sent_at"?: string | null,"status"?: Database["public"]['Enums']["order_status"],"supplier_id"?: string,"total_amount"?: number | null,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "purchase_orders_marketplace_order_id_fkey"
      columns: ["marketplace_order_id"]
isOneToOne: true
      referencedRelation: "marketplace_orders"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "purchase_orders_marketplace_order_id_fkey"
      columns: ["marketplace_order_id"]
isOneToOne: true
      referencedRelation: "v_marketplace_order_facts"
      referencedColumns: ["order_id"]
    },{
      foreignKeyName: "purchase_orders_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "purchase_orders_supplier_id_fkey"
      columns: ["supplier_id"]
isOneToOne: false
      referencedRelation: "suppliers"
      referencedColumns: ["id"]
    }
                  ]
                },"purchase_receipt_lines": {
                  Row: {
                    "barcode": string | null,"case_quantity": number | null,"created_at": string,"discrepancy_reason": string | null,"document_key": string | null,"document_position": number | null,"document_unit": string | null,"expiry_basis": string | null,"expiry_date": string | null,"gs1_ai": Json | null,"gs1_raw": string | null,"gtin": string | null,"id": string,"line_status": Database["public"]['Enums']["receipt_line_status"],"lot_basis": string | null,"lot_number": string | null,"off_order": boolean,"open_reason": string | null,"order_line_item_id": string | null,"pack_basis": string | null,"pack_size": number | null,"part_of": string | null,"product_id": string | null,"production_date": string | null,"qty_documented": number | null,"qty_expected": number | null,"qty_posted": number,"qty_received": number,"raw_product_name": string,"receipt_id": string,"received_basis": string | null,"scanned_at": string | null,"scanned_by": string | null,"sku": string | null,"sort_order": number,"sscc": string | null,"unit": Database["public"]['Enums']["unit_of_measure"]
                  }
                  ComputedFields: never
                  Insert: {
                    "barcode"?: string | null,"case_quantity"?: number | null,"created_at"?: string,"discrepancy_reason"?: string | null,"document_key"?: string | null,"document_position"?: number | null,"document_unit"?: string | null,"expiry_basis"?: string | null,"expiry_date"?: string | null,"gs1_ai"?: Json | null,"gs1_raw"?: string | null,"gtin"?: string | null,"id"?: string,"line_status"?: Database["public"]['Enums']["receipt_line_status"],"lot_basis"?: string | null,"lot_number"?: string | null,"off_order"?: boolean,"open_reason"?: string | null,"order_line_item_id"?: string | null,"pack_basis"?: string | null,"pack_size"?: number | null,"part_of"?: string | null,"product_id"?: string | null,"production_date"?: string | null,"qty_documented"?: number | null,"qty_expected"?: number | null,"qty_posted"?: number,"qty_received"?: number,"raw_product_name": string,"receipt_id": string,"received_basis"?: string | null,"scanned_at"?: string | null,"scanned_by"?: string | null,"sku"?: string | null,"sort_order"?: number,"sscc"?: string | null,"unit"?: Database["public"]['Enums']["unit_of_measure"]
                  }
                  Update: {
                    "barcode"?: string | null,"case_quantity"?: number | null,"created_at"?: string,"discrepancy_reason"?: string | null,"document_key"?: string | null,"document_position"?: number | null,"document_unit"?: string | null,"expiry_basis"?: string | null,"expiry_date"?: string | null,"gs1_ai"?: Json | null,"gs1_raw"?: string | null,"gtin"?: string | null,"id"?: string,"line_status"?: Database["public"]['Enums']["receipt_line_status"],"lot_basis"?: string | null,"lot_number"?: string | null,"off_order"?: boolean,"open_reason"?: string | null,"order_line_item_id"?: string | null,"pack_basis"?: string | null,"pack_size"?: number | null,"part_of"?: string | null,"product_id"?: string | null,"production_date"?: string | null,"qty_documented"?: number | null,"qty_expected"?: number | null,"qty_posted"?: number,"qty_received"?: number,"raw_product_name"?: string,"receipt_id"?: string,"received_basis"?: string | null,"scanned_at"?: string | null,"scanned_by"?: string | null,"sku"?: string | null,"sort_order"?: number,"sscc"?: string | null,"unit"?: Database["public"]['Enums']["unit_of_measure"]
                  }
                  Relationships: [
                    {
      foreignKeyName: "purchase_receipt_lines_order_line_item_id_fkey"
      columns: ["order_line_item_id"]
isOneToOne: false
      referencedRelation: "order_line_items"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "purchase_receipt_lines_part_of_fkey"
      columns: ["part_of"]
isOneToOne: false
      referencedRelation: "purchase_receipt_lines"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "purchase_receipt_lines_product_id_fkey"
      columns: ["product_id"]
isOneToOne: false
      referencedRelation: "ingredient_products"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "purchase_receipt_lines_product_id_fkey"
      columns: ["product_id"]
isOneToOne: false
      referencedRelation: "v_ingredient_requirements"
      referencedColumns: ["ingredient_product_id"]
    },{
      foreignKeyName: "purchase_receipt_lines_product_id_fkey"
      columns: ["product_id"]
isOneToOne: false
      referencedRelation: "v_preparation_inputs"
      referencedColumns: ["input_id"]
    },{
      foreignKeyName: "purchase_receipt_lines_product_id_fkey"
      columns: ["product_id"]
isOneToOne: false
      referencedRelation: "v_price_heads"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "purchase_receipt_lines_receipt_id_fkey"
      columns: ["receipt_id"]
isOneToOne: false
      referencedRelation: "purchase_receipts"
      referencedColumns: ["id"]
    }
                  ]
                },"purchase_receipt_scans": {
                  Row: {
                    "code": string | null,"created_at": string,"created_by": string,"line_id": string | null,"link": string,"qty": number,"receipt_id": string,"scan_key": string
                  }
                  ComputedFields: never
                  Insert: {
                    "code"?: string | null,"created_at"?: string,"created_by": string,"line_id"?: string | null,"link": string,"qty": number,"receipt_id": string,"scan_key": string
                  }
                  Update: {
                    "code"?: string | null,"created_at"?: string,"created_by"?: string,"line_id"?: string | null,"link"?: string,"qty"?: number,"receipt_id"?: string,"scan_key"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "purchase_receipt_scans_line_id_fkey"
      columns: ["line_id"]
isOneToOne: false
      referencedRelation: "purchase_receipt_lines"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "purchase_receipt_scans_receipt_id_fkey"
      columns: ["receipt_id"]
isOneToOne: false
      referencedRelation: "purchase_receipts"
      referencedColumns: ["id"]
    }
                  ]
                },"purchase_receipts": {
                  Row: {
                    "completed_at": string | null,"created_at": string,"created_by": string,"ddt_date": string | null,"ddt_number": string | null,"id": string,"initial_stock": boolean,"last_line_at": string | null,"last_line_id": string | null,"mode": Database["public"]['Enums']["receipt_mode"],"notes": string | null,"organization_id": string,"purchase_order_id": string | null,"source_document_id": string | null,"status": Database["public"]['Enums']["receipt_status"],"supplier_id": string | null,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "completed_at"?: string | null,"created_at"?: string,"created_by": string,"ddt_date"?: string | null,"ddt_number"?: string | null,"id"?: string,"initial_stock"?: boolean,"last_line_at"?: string | null,"last_line_id"?: string | null,"mode": Database["public"]['Enums']["receipt_mode"],"notes"?: string | null,"organization_id": string,"purchase_order_id"?: string | null,"source_document_id"?: string | null,"status"?: Database["public"]['Enums']["receipt_status"],"supplier_id"?: string | null,"updated_at"?: string
                  }
                  Update: {
                    "completed_at"?: string | null,"created_at"?: string,"created_by"?: string,"ddt_date"?: string | null,"ddt_number"?: string | null,"id"?: string,"initial_stock"?: boolean,"last_line_at"?: string | null,"last_line_id"?: string | null,"mode"?: Database["public"]['Enums']["receipt_mode"],"notes"?: string | null,"organization_id"?: string,"purchase_order_id"?: string | null,"source_document_id"?: string | null,"status"?: Database["public"]['Enums']["receipt_status"],"supplier_id"?: string | null,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "purchase_receipts_last_line_fk"
      columns: ["last_line_id","id"]
isOneToOne: false
      referencedRelation: "purchase_receipt_lines"
      referencedColumns: ["id","receipt_id"]
    },{
      foreignKeyName: "purchase_receipts_order_same_org"
      columns: ["organization_id","purchase_order_id"]
isOneToOne: false
      referencedRelation: "purchase_orders"
      referencedColumns: ["organization_id","id"]
    },{
      foreignKeyName: "purchase_receipts_order_same_org"
      columns: ["organization_id","purchase_order_id"]
isOneToOne: false
      referencedRelation: "v_open_orders"
      referencedColumns: ["organization_id","order_id"]
    },{
      foreignKeyName: "purchase_receipts_order_same_org"
      columns: ["organization_id","purchase_order_id"]
isOneToOne: false
      referencedRelation: "v_received_order_lines"
      referencedColumns: ["organization_id","purchase_order_id"]
    },{
      foreignKeyName: "purchase_receipts_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "purchase_receipts_purchase_order_id_fkey"
      columns: ["purchase_order_id"]
isOneToOne: false
      referencedRelation: "purchase_orders"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "purchase_receipts_purchase_order_id_fkey"
      columns: ["purchase_order_id"]
isOneToOne: false
      referencedRelation: "v_open_orders"
      referencedColumns: ["order_id"]
    },{
      foreignKeyName: "purchase_receipts_purchase_order_id_fkey"
      columns: ["purchase_order_id"]
isOneToOne: false
      referencedRelation: "v_received_order_lines"
      referencedColumns: ["purchase_order_id"]
    },{
      foreignKeyName: "purchase_receipts_source_document_id_fkey"
      columns: ["source_document_id"]
isOneToOne: false
      referencedRelation: "commercial_documents"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "purchase_receipts_source_document_id_fkey"
      columns: ["source_document_id"]
isOneToOne: false
      referencedRelation: "v_documents_attention"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "purchase_receipts_supplier_id_fkey"
      columns: ["supplier_id"]
isOneToOne: false
      referencedRelation: "suppliers"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "purchase_receipts_supplier_same_org"
      columns: ["organization_id","supplier_id"]
isOneToOne: false
      referencedRelation: "suppliers"
      referencedColumns: ["organization_id","id"]
    }
                  ]
                },"recipe_ingredients": {
                  Row: {
                    "id": string,"ingredient_product_id": string,"quantity": number,"recipe_id": string,"sort_order": number,"unit": Database["public"]['Enums']["unit_of_measure"]
                  }
                  ComputedFields: never
                  Insert: {
                    "id"?: string,"ingredient_product_id": string,"quantity": number,"recipe_id": string,"sort_order"?: number,"unit": Database["public"]['Enums']["unit_of_measure"]
                  }
                  Update: {
                    "id"?: string,"ingredient_product_id"?: string,"quantity"?: number,"recipe_id"?: string,"sort_order"?: number,"unit"?: Database["public"]['Enums']["unit_of_measure"]
                  }
                  Relationships: [
                    {
      foreignKeyName: "recipe_ingredients_ingredient_product_id_fkey"
      columns: ["ingredient_product_id"]
isOneToOne: false
      referencedRelation: "ingredient_products"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "recipe_ingredients_ingredient_product_id_fkey"
      columns: ["ingredient_product_id"]
isOneToOne: false
      referencedRelation: "v_ingredient_requirements"
      referencedColumns: ["ingredient_product_id"]
    },{
      foreignKeyName: "recipe_ingredients_ingredient_product_id_fkey"
      columns: ["ingredient_product_id"]
isOneToOne: false
      referencedRelation: "v_preparation_inputs"
      referencedColumns: ["input_id"]
    },{
      foreignKeyName: "recipe_ingredients_ingredient_product_id_fkey"
      columns: ["ingredient_product_id"]
isOneToOne: false
      referencedRelation: "v_price_heads"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "recipe_ingredients_recipe_id_fkey"
      columns: ["recipe_id"]
isOneToOne: false
      referencedRelation: "recipes"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "recipe_ingredients_recipe_id_fkey"
      columns: ["recipe_id"]
isOneToOne: false
      referencedRelation: "v_recipe_costs"
      referencedColumns: ["recipe_id"]
    },{
      foreignKeyName: "recipe_ingredients_recipe_id_fkey"
      columns: ["recipe_id"]
isOneToOne: false
      referencedRelation: "v_recipe_costs_with_source"
      referencedColumns: ["recipe_id"]
    }
                  ]
                },"recipe_oven_profiles": {
                  Row: {
                    "bake_minutes": number | null,"organization_id": string,"pieces_per_load": number | null,"prep_minutes": number | null,"recipe_id": string,"resource_id": string | null,"rest_minutes": number | null,"updated_at": string,"updated_by": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "bake_minutes"?: number | null,"organization_id": string,"pieces_per_load"?: number | null,"prep_minutes"?: number | null,"recipe_id": string,"resource_id"?: string | null,"rest_minutes"?: number | null,"updated_at"?: string,"updated_by"?: string | null
                  }
                  Update: {
                    "bake_minutes"?: number | null,"organization_id"?: string,"pieces_per_load"?: number | null,"prep_minutes"?: number | null,"recipe_id"?: string,"resource_id"?: string | null,"rest_minutes"?: number | null,"updated_at"?: string,"updated_by"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "recipe_oven_profiles_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "recipe_oven_profiles_recipe_id_fkey"
      columns: ["recipe_id"]
isOneToOne: true
      referencedRelation: "recipes"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "recipe_oven_profiles_recipe_id_fkey"
      columns: ["recipe_id"]
isOneToOne: true
      referencedRelation: "v_recipe_costs"
      referencedColumns: ["recipe_id"]
    },{
      foreignKeyName: "recipe_oven_profiles_recipe_id_fkey"
      columns: ["recipe_id"]
isOneToOne: true
      referencedRelation: "v_recipe_costs_with_source"
      referencedColumns: ["recipe_id"]
    },{
      foreignKeyName: "recipe_oven_profiles_resource_id_fkey"
      columns: ["resource_id"]
isOneToOne: false
      referencedRelation: "production_resources"
      referencedColumns: ["id"]
    }
                  ]
                },"recipes": {
                  Row: {
                    "base_portions": number,"category": string | null,"created_at": string,"emoji": string | null,"id": string,"is_active": boolean,"name": string,"notes": string | null,"organization_id": string,"sell_price_per_portion": number | null,"updated_at": string,"vat_rate": number | null,"yield_quantity": number | null,"yield_unit": Database["public"]['Enums']["unit_of_measure"]
                  }
                  ComputedFields: never
                  Insert: {
                    "base_portions": number,"category"?: string | null,"created_at"?: string,"emoji"?: string | null,"id"?: string,"is_active"?: boolean,"name": string,"notes"?: string | null,"organization_id": string,"sell_price_per_portion"?: number | null,"updated_at"?: string,"vat_rate"?: number | null,"yield_quantity"?: number | null,"yield_unit"?: Database["public"]['Enums']["unit_of_measure"]
                  }
                  Update: {
                    "base_portions"?: number,"category"?: string | null,"created_at"?: string,"emoji"?: string | null,"id"?: string,"is_active"?: boolean,"name"?: string,"notes"?: string | null,"organization_id"?: string,"sell_price_per_portion"?: number | null,"updated_at"?: string,"vat_rate"?: number | null,"yield_quantity"?: number | null,"yield_unit"?: Database["public"]['Enums']["unit_of_measure"]
                  }
                  Relationships: [
                    {
      foreignKeyName: "recipes_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    }
                  ]
                },"reconciliation_runs": {
                  Row: {
                    "anomalies": number,"findings": NonNullable<Json>,"id": string,"ran_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "anomalies": number,"findings": NonNullable<Json>,"id"?: string,"ran_at"?: string
                  }
                  Update: {
                    "anomalies"?: number,"findings"?: NonNullable<Json>,"id"?: string,"ran_at"?: string
                  }
                  Relationships: [
                    
                  ]
                },"resource_occupations": {
                  Row: {
                    "created_at": string,"created_by": string | null,"ends_at": string,"id": string,"label": string,"organization_id": string,"resource_id": string,"starts_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"created_by"?: string | null,"ends_at": string,"id"?: string,"label": string,"organization_id": string,"resource_id": string,"starts_at": string
                  }
                  Update: {
                    "created_at"?: string,"created_by"?: string | null,"ends_at"?: string,"id"?: string,"label"?: string,"organization_id"?: string,"resource_id"?: string,"starts_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "resource_occupations_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "resource_occupations_resource_id_fkey"
      columns: ["resource_id"]
isOneToOne: false
      referencedRelation: "production_resources"
      referencedColumns: ["id"]
    }
                  ]
                },"sale_lines": {
                  Row: {
                    "absorbed_by_count_id": string | null,"analytics_factor": number | null,"analytics_linked_at": string | null,"analytics_unit": string | null,"exception": string | null,"external_line_id": string | null,"external_product_ref": string,"id": string,"line_amount": number | null,"organization_id": string,"product_name_snapshot": string,"quantity": number,"recipe_id": string | null,"sale_id": string,"sort_order": number,"status": Database["public"]['Enums']["sale_line_status"],"unit_price": number | null,"vat_rate": number | null,"vat_source": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "absorbed_by_count_id"?: string | null,"analytics_factor"?: number | null,"analytics_linked_at"?: string | null,"analytics_unit"?: string | null,"exception"?: string | null,"external_line_id"?: string | null,"external_product_ref": string,"id"?: string,"line_amount"?: number | null,"organization_id": string,"product_name_snapshot": string,"quantity": number,"recipe_id"?: string | null,"sale_id": string,"sort_order"?: number,"status"?: Database["public"]['Enums']["sale_line_status"],"unit_price"?: number | null,"vat_rate"?: number | null,"vat_source"?: string | null
                  }
                  Update: {
                    "absorbed_by_count_id"?: string | null,"analytics_factor"?: number | null,"analytics_linked_at"?: string | null,"analytics_unit"?: string | null,"exception"?: string | null,"external_line_id"?: string | null,"external_product_ref"?: string,"id"?: string,"line_amount"?: number | null,"organization_id"?: string,"product_name_snapshot"?: string,"quantity"?: number,"recipe_id"?: string | null,"sale_id"?: string,"sort_order"?: number,"status"?: Database["public"]['Enums']["sale_line_status"],"unit_price"?: number | null,"vat_rate"?: number | null,"vat_source"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "sale_lines_absorbed_by_count_id_fkey"
      columns: ["absorbed_by_count_id"]
isOneToOne: false
      referencedRelation: "counter_counts"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "sale_lines_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "sale_lines_recipe_id_fkey"
      columns: ["recipe_id"]
isOneToOne: false
      referencedRelation: "recipes"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "sale_lines_recipe_id_fkey"
      columns: ["recipe_id"]
isOneToOne: false
      referencedRelation: "v_recipe_costs"
      referencedColumns: ["recipe_id"]
    },{
      foreignKeyName: "sale_lines_recipe_id_fkey"
      columns: ["recipe_id"]
isOneToOne: false
      referencedRelation: "v_recipe_costs_with_source"
      referencedColumns: ["recipe_id"]
    },{
      foreignKeyName: "sale_lines_sale_id_fkey"
      columns: ["sale_id"]
isOneToOne: false
      referencedRelation: "sales"
      referencedColumns: ["id"]
    }
                  ]
                },"sales": {
                  Row: {
                    "created_at": string,"created_by": string | null,"customer_id": string | null,"external_sale_id": string,"external_store_id": string,"id": string,"notes": string | null,"organization_id": string,"sold_at": string,"source": string,"status": Database["public"]['Enums']["sale_status"],"total_amount": number | null,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"created_by"?: string | null,"customer_id"?: string | null,"external_sale_id": string,"external_store_id"?: string,"id"?: string,"notes"?: string | null,"organization_id": string,"sold_at": string,"source": string,"status"?: Database["public"]['Enums']["sale_status"],"total_amount"?: number | null,"updated_at"?: string
                  }
                  Update: {
                    "created_at"?: string,"created_by"?: string | null,"customer_id"?: string | null,"external_sale_id"?: string,"external_store_id"?: string,"id"?: string,"notes"?: string | null,"organization_id"?: string,"sold_at"?: string,"source"?: string,"status"?: Database["public"]['Enums']["sale_status"],"total_amount"?: number | null,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "sales_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    }
                  ]
                },"scheduled_job_targets": {
                  Row: {
                    "auth_header": string | null,"job_name": string,"updated_at": string,"url": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "auth_header"?: string | null,"job_name": string,"updated_at"?: string,"url"?: string | null
                  }
                  Update: {
                    "auth_header"?: string | null,"job_name"?: string,"updated_at"?: string,"url"?: string | null
                  }
                  Relationships: [
                    
                  ]
                },"shared_item_links": {
                  Row: {
                    "catalog_item_id": string,"ingredient_product_id": string,"organization_id": string,"supplier_id": string,"updated_at": string,"verified_by": string
                  }
                  ComputedFields: never
                  Insert: {
                    "catalog_item_id": string,"ingredient_product_id": string,"organization_id": string,"supplier_id": string,"updated_at"?: string,"verified_by": string
                  }
                  Update: {
                    "catalog_item_id"?: string,"ingredient_product_id"?: string,"organization_id"?: string,"supplier_id"?: string,"updated_at"?: string,"verified_by"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "shared_item_links_catalog_item_id_fkey"
      columns: ["catalog_item_id"]
isOneToOne: false
      referencedRelation: "supplier_catalog_items"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "shared_item_links_organization_id_ingredient_product_id_fkey"
      columns: ["organization_id","ingredient_product_id"]
isOneToOne: false
      referencedRelation: "ingredient_products"
      referencedColumns: ["organization_id","id"]
    },{
      foreignKeyName: "shared_item_links_organization_id_ingredient_product_id_fkey"
      columns: ["organization_id","ingredient_product_id"]
isOneToOne: false
      referencedRelation: "v_price_heads"
      referencedColumns: ["organization_id","id"]
    },{
      foreignKeyName: "shared_item_links_organization_id_supplier_id_fkey"
      columns: ["organization_id","supplier_id"]
isOneToOne: false
      referencedRelation: "suppliers"
      referencedColumns: ["organization_id","id"]
    }
                  ]
                },"shared_receipt_decisions": {
                  Row: {
                    "checked_at": string,"checked_by": string,"marketplace_order_id": string,"organization_id": string,"receipt_id": string,"receipt_version": string
                  }
                  ComputedFields: never
                  Insert: {
                    "checked_at"?: string,"checked_by": string,"marketplace_order_id": string,"organization_id": string,"receipt_id": string,"receipt_version": string
                  }
                  Update: {
                    "checked_at"?: string,"checked_by"?: string,"marketplace_order_id"?: string,"organization_id"?: string,"receipt_id"?: string,"receipt_version"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "shared_receipt_decisions_marketplace_order_id_fkey"
      columns: ["marketplace_order_id"]
isOneToOne: false
      referencedRelation: "marketplace_orders"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "shared_receipt_decisions_marketplace_order_id_fkey"
      columns: ["marketplace_order_id"]
isOneToOne: false
      referencedRelation: "v_marketplace_order_facts"
      referencedColumns: ["order_id"]
    },{
      foreignKeyName: "shared_receipt_decisions_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "shared_receipt_decisions_receipt_id_fkey"
      columns: ["receipt_id"]
isOneToOne: false
      referencedRelation: "purchase_receipts"
      referencedColumns: ["id"]
    }
                  ]
                },"supplier_catalog_items": {
                  Row: {
                    "created_at": string,"created_by": string | null,"id": string,"is_active": boolean,"name": string,"sku": string | null,"supplier_org_id": string,"unit": Database["public"]['Enums']["unit_of_measure"],"unit_price": number | null,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"created_by"?: string | null,"id"?: string,"is_active"?: boolean,"name": string,"sku"?: string | null,"supplier_org_id": string,"unit": Database["public"]['Enums']["unit_of_measure"],"unit_price"?: number | null,"updated_at"?: string
                  }
                  Update: {
                    "created_at"?: string,"created_by"?: string | null,"id"?: string,"is_active"?: boolean,"name"?: string,"sku"?: string | null,"supplier_org_id"?: string,"unit"?: Database["public"]['Enums']["unit_of_measure"],"unit_price"?: number | null,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "supplier_catalog_items_supplier_org_id_fkey"
      columns: ["supplier_org_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    }
                  ]
                },"supplier_connection_keys": {
                  Row: {
                    "created_at": string,"created_by": string | null,"id": string,"is_active": boolean,"key_hash": string,"key_prefix": string,"label": string | null,"revoked_at": string | null,"revoked_by": string | null,"supplier_org_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"created_by"?: string | null,"id"?: string,"is_active"?: boolean,"key_hash": string,"key_prefix": string,"label"?: string | null,"revoked_at"?: string | null,"revoked_by"?: string | null,"supplier_org_id": string
                  }
                  Update: {
                    "created_at"?: string,"created_by"?: string | null,"id"?: string,"is_active"?: boolean,"key_hash"?: string,"key_prefix"?: string,"label"?: string | null,"revoked_at"?: string | null,"revoked_by"?: string | null,"supplier_org_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "supplier_connection_keys_supplier_org_id_fkey"
      columns: ["supplier_org_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    }
                  ]
                },"supplier_customer_connections": {
                  Row: {
                    "connection_key_id": string | null,"created_at": string,"created_by": string | null,"customer_org_id": string,"id": string,"revoked_at": string | null,"revoked_by": string | null,"status": Database["public"]['Enums']["connection_status"],"supplier_org_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "connection_key_id"?: string | null,"created_at"?: string,"created_by"?: string | null,"customer_org_id": string,"id"?: string,"revoked_at"?: string | null,"revoked_by"?: string | null,"status"?: Database["public"]['Enums']["connection_status"],"supplier_org_id": string
                  }
                  Update: {
                    "connection_key_id"?: string | null,"created_at"?: string,"created_by"?: string | null,"customer_org_id"?: string,"id"?: string,"revoked_at"?: string | null,"revoked_by"?: string | null,"status"?: Database["public"]['Enums']["connection_status"],"supplier_org_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "supplier_customer_connections_connection_key_id_fkey"
      columns: ["connection_key_id"]
isOneToOne: false
      referencedRelation: "supplier_connection_keys"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "supplier_customer_connections_customer_org_id_fkey"
      columns: ["customer_org_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "supplier_customer_connections_supplier_org_id_fkey"
      columns: ["supplier_org_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    }
                  ]
                },"supplier_item_links": {
                  Row: {
                    "created_at": string,"id": string,"ingredient_product_id": string,"item_code": string | null,"item_description": string,"item_key": string,"organization_id": string,"pack_content_unit": Database["public"]['Enums']["unit_of_measure"] | null,"pack_set_at": string | null,"pack_set_by": string | null,"pack_size": number | null,"pack_unit": string | null,"supplier_id": string,"updated_at": string,"verified_by": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"id"?: string,"ingredient_product_id": string,"item_code"?: string | null,"item_description": string,"item_key": string,"organization_id": string,"pack_content_unit"?: Database["public"]['Enums']["unit_of_measure"] | null,"pack_set_at"?: string | null,"pack_set_by"?: string | null,"pack_size"?: number | null,"pack_unit"?: string | null,"supplier_id": string,"updated_at"?: string,"verified_by"?: string | null
                  }
                  Update: {
                    "created_at"?: string,"id"?: string,"ingredient_product_id"?: string,"item_code"?: string | null,"item_description"?: string,"item_key"?: string,"organization_id"?: string,"pack_content_unit"?: Database["public"]['Enums']["unit_of_measure"] | null,"pack_set_at"?: string | null,"pack_set_by"?: string | null,"pack_size"?: number | null,"pack_unit"?: string | null,"supplier_id"?: string,"updated_at"?: string,"verified_by"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "supplier_item_links_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "supplier_item_links_product_same_org"
      columns: ["organization_id","ingredient_product_id"]
isOneToOne: false
      referencedRelation: "ingredient_products"
      referencedColumns: ["organization_id","id"]
    },{
      foreignKeyName: "supplier_item_links_product_same_org"
      columns: ["organization_id","ingredient_product_id"]
isOneToOne: false
      referencedRelation: "v_price_heads"
      referencedColumns: ["organization_id","id"]
    },{
      foreignKeyName: "supplier_item_links_supplier_same_org"
      columns: ["organization_id","supplier_id"]
isOneToOne: false
      referencedRelation: "suppliers"
      referencedColumns: ["organization_id","id"]
    }
                  ]
                },"supplier_price_list": {
                  Row: {
                    "created_at": string,"id": string,"ingredient_product_id": string,"is_active": boolean,"organization_id": string,"supplier_id": string,"unit": Database["public"]['Enums']["unit_of_measure"],"unit_price": number,"valid_from": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"id"?: string,"ingredient_product_id": string,"is_active"?: boolean,"organization_id": string,"supplier_id": string,"unit": Database["public"]['Enums']["unit_of_measure"],"unit_price": number,"valid_from"?: string
                  }
                  Update: {
                    "created_at"?: string,"id"?: string,"ingredient_product_id"?: string,"is_active"?: boolean,"organization_id"?: string,"supplier_id"?: string,"unit"?: Database["public"]['Enums']["unit_of_measure"],"unit_price"?: number,"valid_from"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "supplier_price_list_ingredient_product_id_fkey"
      columns: ["ingredient_product_id"]
isOneToOne: false
      referencedRelation: "ingredient_products"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "supplier_price_list_ingredient_product_id_fkey"
      columns: ["ingredient_product_id"]
isOneToOne: false
      referencedRelation: "v_ingredient_requirements"
      referencedColumns: ["ingredient_product_id"]
    },{
      foreignKeyName: "supplier_price_list_ingredient_product_id_fkey"
      columns: ["ingredient_product_id"]
isOneToOne: false
      referencedRelation: "v_preparation_inputs"
      referencedColumns: ["input_id"]
    },{
      foreignKeyName: "supplier_price_list_ingredient_product_id_fkey"
      columns: ["ingredient_product_id"]
isOneToOne: false
      referencedRelation: "v_price_heads"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "supplier_price_list_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "supplier_price_list_supplier_id_fkey"
      columns: ["supplier_id"]
isOneToOne: false
      referencedRelation: "suppliers"
      referencedColumns: ["id"]
    }
                  ]
                },"suppliers": {
                  Row: {
                    "created_at": string,"email": string,"id": string,"is_active": boolean,"name": string,"notes": string | null,"organization_id": string,"phone": string | null,"portal_token_version": number,"supplier_org_id": string | null,"vat_number": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"email": string,"id"?: string,"is_active"?: boolean,"name": string,"notes"?: string | null,"organization_id": string,"phone"?: string | null,"portal_token_version"?: number,"supplier_org_id"?: string | null,"vat_number"?: string | null
                  }
                  Update: {
                    "created_at"?: string,"email"?: string,"id"?: string,"is_active"?: boolean,"name"?: string,"notes"?: string | null,"organization_id"?: string,"phone"?: string | null,"portal_token_version"?: number,"supplier_org_id"?: string | null,"vat_number"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "suppliers_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "suppliers_supplier_org_id_fkey"
      columns: ["supplier_org_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    }
                  ]
                },"whatsapp_ai_calls": {
                  Row: {
                    "cost": number | null,"created_at": string,"event_id": string | null,"id": string,"input_tokens": number | null,"latency_ms": number | null,"mode": string,"model": string,"organization_id": string | null,"outcome": string,"output_tokens": number | null
                  }
                  ComputedFields: never
                  Insert: {
                    "cost"?: number | null,"created_at"?: string,"event_id"?: string | null,"id"?: string,"input_tokens"?: number | null,"latency_ms"?: number | null,"mode": string,"model": string,"organization_id"?: string | null,"outcome": string,"output_tokens"?: number | null
                  }
                  Update: {
                    "cost"?: number | null,"created_at"?: string,"event_id"?: string | null,"id"?: string,"input_tokens"?: number | null,"latency_ms"?: number | null,"mode"?: string,"model"?: string,"organization_id"?: string | null,"outcome"?: string,"output_tokens"?: number | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "whatsapp_ai_calls_event_id_fkey"
      columns: ["event_id"]
isOneToOne: false
      referencedRelation: "whatsapp_events"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "whatsapp_ai_calls_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    }
                  ]
                },"whatsapp_events": {
                  Row: {
                    "created_at": string,"id": string,"kind": string,"link_id": string | null,"media_id": string | null,"media_mime": string | null,"media_sha256": string | null,"organization_id": string | null,"processed_at": string | null,"reply": Json | null,"reply_sent": boolean,"status": string,"transcript": Json | null,"transcript_status": string | null,"wamid": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"id"?: string,"kind": string,"link_id"?: string | null,"media_id"?: string | null,"media_mime"?: string | null,"media_sha256"?: string | null,"organization_id"?: string | null,"processed_at"?: string | null,"reply"?: Json | null,"reply_sent"?: boolean,"status"?: string,"transcript"?: Json | null,"transcript_status"?: string | null,"wamid": string
                  }
                  Update: {
                    "created_at"?: string,"id"?: string,"kind"?: string,"link_id"?: string | null,"media_id"?: string | null,"media_mime"?: string | null,"media_sha256"?: string | null,"organization_id"?: string | null,"processed_at"?: string | null,"reply"?: Json | null,"reply_sent"?: boolean,"status"?: string,"transcript"?: Json | null,"transcript_status"?: string | null,"wamid"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "whatsapp_events_link_id_fkey"
      columns: ["link_id"]
isOneToOne: false
      referencedRelation: "whatsapp_links"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "whatsapp_events_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    }
                  ]
                },"whatsapp_link_attempts": {
                  Row: {
                    "failures": number,"sender_key": string,"updated_at": string,"window_started_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "failures"?: number,"sender_key": string,"updated_at"?: string,"window_started_at"?: string
                  }
                  Update: {
                    "failures"?: number,"sender_key"?: string,"updated_at"?: string,"window_started_at"?: string
                  }
                  Relationships: [
                    
                  ]
                },"whatsapp_links": {
                  Row: {
                    "channel": string,"code_expires_at": string | null,"code_hash": string | null,"created_at": string,"display_hint": string | null,"id": string,"last_seen_at": string | null,"organization_id": string,"phone_number_id": string | null,"revoked_at": string | null,"revoked_reason": string | null,"status": string,"user_id": string,"verified_at": string | null,"wa_phone": string | null,"wa_user_id": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "channel"?: string,"code_expires_at"?: string | null,"code_hash"?: string | null,"created_at"?: string,"display_hint"?: string | null,"id"?: string,"last_seen_at"?: string | null,"organization_id": string,"phone_number_id"?: string | null,"revoked_at"?: string | null,"revoked_reason"?: string | null,"status"?: string,"user_id": string,"verified_at"?: string | null,"wa_phone"?: string | null,"wa_user_id"?: string | null
                  }
                  Update: {
                    "channel"?: string,"code_expires_at"?: string | null,"code_hash"?: string | null,"created_at"?: string,"display_hint"?: string | null,"id"?: string,"last_seen_at"?: string | null,"organization_id"?: string,"phone_number_id"?: string | null,"revoked_at"?: string | null,"revoked_reason"?: string | null,"status"?: string,"user_id"?: string,"verified_at"?: string | null,"wa_phone"?: string | null,"wa_user_id"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "whatsapp_links_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    }
                  ]
                },"whatsapp_proposals": {
                  Row: {
                    "action_id": string,"applied_at": string | null,"created_at": string,"error": string | null,"expires_at": string,"fingerprint": string | null,"id": string,"kind": string,"link_id": string | null,"organization_id": string,"payload": NonNullable<Json>,"pending": Json | null,"receipt": Json | null,"request_key": string,"revision": number,"source_event_id": string | null,"status": string,"summary": string,"updated_at": string,"user_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "action_id": string,"applied_at"?: string | null,"created_at"?: string,"error"?: string | null,"expires_at": string,"fingerprint"?: string | null,"id"?: string,"kind": string,"link_id"?: string | null,"organization_id": string,"payload"?: NonNullable<Json>,"pending"?: Json | null,"receipt"?: Json | null,"request_key"?: string,"revision"?: number,"source_event_id"?: string | null,"status"?: string,"summary": string,"updated_at"?: string,"user_id": string
                  }
                  Update: {
                    "action_id"?: string,"applied_at"?: string | null,"created_at"?: string,"error"?: string | null,"expires_at"?: string,"fingerprint"?: string | null,"id"?: string,"kind"?: string,"link_id"?: string | null,"organization_id"?: string,"payload"?: NonNullable<Json>,"pending"?: Json | null,"receipt"?: Json | null,"request_key"?: string,"revision"?: number,"source_event_id"?: string | null,"status"?: string,"summary"?: string,"updated_at"?: string,"user_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "whatsapp_proposals_link_id_fkey"
      columns: ["link_id"]
isOneToOne: false
      referencedRelation: "whatsapp_links"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "whatsapp_proposals_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "whatsapp_proposals_source_event_id_fkey"
      columns: ["source_event_id"]
isOneToOne: false
      referencedRelation: "whatsapp_events"
      referencedColumns: ["id"]
    }
                  ]
                },"work_draft_discards": {
                  Row: {
                    "discarded_at": string,"kind": string,"organization_id": string,"owner_id": string,"scope": string,"seq": number,"writer_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "discarded_at"?: string,"kind": string,"organization_id": string,"owner_id": string,"scope"?: string,"seq": number,"writer_id": string
                  }
                  Update: {
                    "discarded_at"?: string,"kind"?: string,"organization_id"?: string,"owner_id"?: string,"scope"?: string,"seq"?: number,"writer_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "work_draft_discards_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    }
                  ]
                },"work_drafts": {
                  Row: {
                    "created_at": string,"id": string,"kind": string,"open_row": string | null,"organization_id": string,"owner_id": string,"payload": NonNullable<Json>,"request_key": string | null,"scope": string,"seq": number | null,"updated_at": string,"writer_id": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"id"?: string,"kind": string,"open_row"?: string | null,"organization_id": string,"owner_id": string,"payload": NonNullable<Json>,"request_key"?: string | null,"scope"?: string,"seq"?: number | null,"updated_at"?: string,"writer_id"?: string | null
                  }
                  Update: {
                    "created_at"?: string,"id"?: string,"kind"?: string,"open_row"?: string | null,"organization_id"?: string,"owner_id"?: string,"payload"?: NonNullable<Json>,"request_key"?: string | null,"scope"?: string,"seq"?: number | null,"updated_at"?: string,"writer_id"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "work_drafts_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    }
                  ]
                }
          }
          Views: {
            "v_counter_close_snapshot": {
                  Row: {
                    "balance": number | null,"business_date": string | null,"opening_qty": number | null,"organization_id": string | null,"produced_qty": number | null,"product_name": string,"remaining_theoretical": number | null,"sellable_product_id": string | null,"sold_qty": number | null,"wasted_qty": number | null
                  }
                  ComputedFields: never
                  Relationships: [
                    
                  ]
                },"v_customer_orders_upcoming": {
                  Row: {
                    "customer_name": string,"items_count": number | null,"order_id": string,"organization_id": string,"pickup_date": string,"pickup_time": string | null,"pieces_count": number | null,"status": Database["public"]['Enums']["customer_order_status"],"total_amount": number | null
                  }
                  ComputedFields: never
                  Relationships: [
                    {
      foreignKeyName: "customer_orders_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    }
                  ]
                },"v_documents_attention": {
                  Row: {
                    "document_date": string,"document_number": string | null,"document_status": Database["public"]['Enums']["document_status"],"document_type": Database["public"]['Enums']["document_type"],"id": string,"open_anomalies": number | null,"organization_id": string,"supplier_name": string | null,"total_amount": number | null
                  }
                  ComputedFields: never
                  Relationships: [
                    {
      foreignKeyName: "commercial_documents_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    }
                  ]
                },"v_expiring_batches": {
                  Row: {
                    "batch_id": string,"days_to_expiry": number | null,"expiry_date": string,"ingredient_name": string,"ingredient_product_id": string,"lot_number": string | null,"organization_id": string,"quantity_remaining": number,"suggested_recipes": (string)[] | null,"supplier_name": string | null,"unit": Database["public"]['Enums']["unit_of_measure"]
                  }
                  ComputedFields: never
                  Relationships: [
                    {
      foreignKeyName: "ingredient_batches_ingredient_product_id_fkey"
      columns: ["ingredient_product_id"]
isOneToOne: false
      referencedRelation: "ingredient_products"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "ingredient_batches_ingredient_product_id_fkey"
      columns: ["ingredient_product_id"]
isOneToOne: false
      referencedRelation: "v_ingredient_requirements"
      referencedColumns: ["ingredient_product_id"]
    },{
      foreignKeyName: "ingredient_batches_ingredient_product_id_fkey"
      columns: ["ingredient_product_id"]
isOneToOne: false
      referencedRelation: "v_preparation_inputs"
      referencedColumns: ["input_id"]
    },{
      foreignKeyName: "ingredient_batches_ingredient_product_id_fkey"
      columns: ["ingredient_product_id"]
isOneToOne: false
      referencedRelation: "v_price_heads"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "ingredient_batches_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    }
                  ]
                },"v_finished_goods_daily_theoretical": {
                  Row: {
                    "adjusted_qty": number | null,"business_date": string | null,"opening_qty": number | null,"organization_id": string | null,"produced_qty": number | null,"product_name": string,"remaining_theoretical": number | null,"sellable_product_id": string | null,"sold_qty": number | null,"wasted_qty": number | null
                  }
                  ComputedFields: never
                  Relationships: [
                    
                  ]
                },"v_ingredient_purchase_stats": {
                  Row: {
                    "first_price": number | null,"ingredient_name": string,"ingredient_product_id": string,"last_price": number | null,"last_received_at": string | null,"orders_count": number | null,"organization_id": string,"total_quantity": number | null,"total_spend": number | null,"unit": Database["public"]['Enums']["unit_of_measure"]
                  }
                  ComputedFields: never
                  Relationships: [
                    {
      foreignKeyName: "order_line_items_ingredient_product_id_fkey"
      columns: ["ingredient_product_id"]
isOneToOne: false
      referencedRelation: "ingredient_products"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "order_line_items_ingredient_product_id_fkey"
      columns: ["ingredient_product_id"]
isOneToOne: false
      referencedRelation: "v_ingredient_requirements"
      referencedColumns: ["ingredient_product_id"]
    },{
      foreignKeyName: "order_line_items_ingredient_product_id_fkey"
      columns: ["ingredient_product_id"]
isOneToOne: false
      referencedRelation: "v_preparation_inputs"
      referencedColumns: ["input_id"]
    },{
      foreignKeyName: "order_line_items_ingredient_product_id_fkey"
      columns: ["ingredient_product_id"]
isOneToOne: false
      referencedRelation: "v_price_heads"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "purchase_orders_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    }
                  ]
                },"v_ingredient_requirements": {
                  Row: {
                    "current_stock": number | null,"current_unit_price": number | null,"estimated_shortage": number | null,"estimated_shortage_cost": number | null,"excluded_lines": number | null,"excluded_recipe_ids": (string)[] | null,"ingredient_name": string,"ingredient_product_id": string,"ingredient_sku": string | null,"organization_id": string,"plan_date": string,"plan_status": Database["public"]['Enums']["plan_status"],"production_plan_id": string,"supplier_email": string | null,"supplier_id": string | null,"supplier_name": string | null,"total_required": number | null,"unit": Database["public"]['Enums']["unit_of_measure"],"unit_incompatible": boolean | null
                  }
                  ComputedFields: never
                  Relationships: [
                    {
      foreignKeyName: "ingredient_products_supplier_id_fkey"
      columns: ["supplier_id"]
isOneToOne: false
      referencedRelation: "suppliers"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "production_plans_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    }
                  ]
                },"v_inventory_lot_coverage": {
                  Row: {
                    "expired_quantity": number | null,"ingredient_product_id": string,"ledger_quantity": number,"lots_excess_quantity": number | null,"lots_quantity": number | null,"open_lots": number | null,"organization_id": string,"unattributed_quantity": number | null,"unit": Database["public"]['Enums']["unit_of_measure"]
                  }
                  ComputedFields: never
                  Relationships: [
                    {
      foreignKeyName: "inventory_levels_ingredient_product_id_fkey"
      columns: ["ingredient_product_id"]
isOneToOne: false
      referencedRelation: "ingredient_products"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "inventory_levels_ingredient_product_id_fkey"
      columns: ["ingredient_product_id"]
isOneToOne: false
      referencedRelation: "v_ingredient_requirements"
      referencedColumns: ["ingredient_product_id"]
    },{
      foreignKeyName: "inventory_levels_ingredient_product_id_fkey"
      columns: ["ingredient_product_id"]
isOneToOne: false
      referencedRelation: "v_preparation_inputs"
      referencedColumns: ["input_id"]
    },{
      foreignKeyName: "inventory_levels_ingredient_product_id_fkey"
      columns: ["ingredient_product_id"]
isOneToOne: false
      referencedRelation: "v_price_heads"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "inventory_levels_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    }
                  ]
                },"v_inventory_lot_review": {
                  Row: {
                    "batches": Json | null,"expired_quantity": number | null,"incompatible": boolean | null,"ingredient_product_id": string,"is_preparation": boolean | null,"last_count_at": string | null,"last_missing_at": string | null,"last_reason": string | null,"ledger_quantity": number,"lots_excess_quantity": number | null,"lots_quantity": number | null,"missing_count": number | null,"missing_quantity": number | null,"name": string,"open_lots": number | null,"organization_id": string,"supplier_name": string | null,"unattributed_quantity": number | null,"unit": Database["public"]['Enums']["unit_of_measure"]
                  }
                  ComputedFields: never
                  Relationships: [
                    {
      foreignKeyName: "inventory_levels_ingredient_product_id_fkey"
      columns: ["ingredient_product_id"]
isOneToOne: false
      referencedRelation: "ingredient_products"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "inventory_levels_ingredient_product_id_fkey"
      columns: ["ingredient_product_id"]
isOneToOne: false
      referencedRelation: "v_ingredient_requirements"
      referencedColumns: ["ingredient_product_id"]
    },{
      foreignKeyName: "inventory_levels_ingredient_product_id_fkey"
      columns: ["ingredient_product_id"]
isOneToOne: false
      referencedRelation: "v_preparation_inputs"
      referencedColumns: ["input_id"]
    },{
      foreignKeyName: "inventory_levels_ingredient_product_id_fkey"
      columns: ["ingredient_product_id"]
isOneToOne: false
      referencedRelation: "v_price_heads"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "inventory_levels_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    }
                  ]
                },"v_inventory_stock_full": {
                  Row: {
                    "current_quantity": number,"deficit": number | null,"ingredient_name": string,"ingredient_product_id": string,"is_active": boolean,"last_updated_at": string,"min_threshold": number,"organization_id": string,"sku": string | null,"stock_status": string | null,"supplier_email": string | null,"supplier_id": string | null,"supplier_name": string | null,"unit": Database["public"]['Enums']["unit_of_measure"],"unit_price": number | null
                  }
                  ComputedFields: never
                  Relationships: [
                    {
      foreignKeyName: "ingredient_products_supplier_id_fkey"
      columns: ["supplier_id"]
isOneToOne: false
      referencedRelation: "suppliers"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "inventory_levels_ingredient_product_id_fkey"
      columns: ["ingredient_product_id"]
isOneToOne: false
      referencedRelation: "ingredient_products"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "inventory_levels_ingredient_product_id_fkey"
      columns: ["ingredient_product_id"]
isOneToOne: false
      referencedRelation: "v_ingredient_requirements"
      referencedColumns: ["ingredient_product_id"]
    },{
      foreignKeyName: "inventory_levels_ingredient_product_id_fkey"
      columns: ["ingredient_product_id"]
isOneToOne: false
      referencedRelation: "v_preparation_inputs"
      referencedColumns: ["input_id"]
    },{
      foreignKeyName: "inventory_levels_ingredient_product_id_fkey"
      columns: ["ingredient_product_id"]
isOneToOne: false
      referencedRelation: "v_price_heads"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "inventory_levels_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    }
                  ]
                },"v_low_stock_alerts": {
                  Row: {
                    "alert_level": string | null,"current_quantity": number,"deficit": number | null,"ingredient_name": string,"ingredient_product_id": string,"ingredient_sku": string | null,"last_updated_at": string,"min_threshold": number,"organization_id": string,"supplier_email": string | null,"supplier_id": string | null,"supplier_name": string | null,"unit": Database["public"]['Enums']["unit_of_measure"],"unit_price": number | null
                  }
                  ComputedFields: never
                  Relationships: [
                    {
      foreignKeyName: "ingredient_products_supplier_id_fkey"
      columns: ["supplier_id"]
isOneToOne: false
      referencedRelation: "suppliers"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "inventory_levels_ingredient_product_id_fkey"
      columns: ["ingredient_product_id"]
isOneToOne: false
      referencedRelation: "ingredient_products"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "inventory_levels_ingredient_product_id_fkey"
      columns: ["ingredient_product_id"]
isOneToOne: false
      referencedRelation: "v_ingredient_requirements"
      referencedColumns: ["ingredient_product_id"]
    },{
      foreignKeyName: "inventory_levels_ingredient_product_id_fkey"
      columns: ["ingredient_product_id"]
isOneToOne: false
      referencedRelation: "v_preparation_inputs"
      referencedColumns: ["input_id"]
    },{
      foreignKeyName: "inventory_levels_ingredient_product_id_fkey"
      columns: ["ingredient_product_id"]
isOneToOne: false
      referencedRelation: "v_price_heads"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "inventory_levels_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    }
                  ]
                },"v_marketplace_order_facts": {
                  Row: {
                    "accepted_at": string | null,"cancelled_at": string | null,"created_at": string,"customer_name": string | null,"customer_org_id": string,"delivered_at": string | null,"line_count": number | null,"order_id": string,"shipped_at": string | null,"status": Database["public"]['Enums']["marketplace_order_status"],"submitted_at": string | null,"supplier_name": string | null,"supplier_org_id": string,"total_value": number | null
                  }
                  ComputedFields: never
                  Relationships: [
                    {
      foreignKeyName: "marketplace_orders_customer_org_id_fkey"
      columns: ["customer_org_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "marketplace_orders_supplier_org_id_fkey"
      columns: ["supplier_org_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    }
                  ]
                },"v_monthly_purchase_spend": {
                  Row: {
                    "month": string | null,"orders_received": number | null,"organization_id": string,"total_spend": number | null
                  }
                  ComputedFields: never
                  Relationships: [
                    {
      foreignKeyName: "purchase_orders_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    }
                  ]
                },"v_open_orders": {
                  Row: {
                    "expected_date": string | null,"line_items_count": number | null,"order_date": string,"order_id": string,"organization_id": string,"sent_at": string | null,"status": Database["public"]['Enums']["order_status"],"supplier_email": string,"supplier_id": string,"supplier_name": string,"total_amount": number | null
                  }
                  ComputedFields: never
                  Relationships: [
                    {
      foreignKeyName: "purchase_orders_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "purchase_orders_supplier_id_fkey"
      columns: ["supplier_id"]
isOneToOne: false
      referencedRelation: "suppliers"
      referencedColumns: ["id"]
    }
                  ]
                },"v_preparation_inputs": {
                  Row: {
                    "input_id": string,"line_id": string,"name": string,"on_hand": number | null,"organization_id": string,"product_id": string,"required": number | null,"supplier_id": string | null,"supplier_name": string | null,"unit": Database["public"]['Enums']["unit_of_measure"],"unit_price": number | null
                  }
                  ComputedFields: never
                  Relationships: [
                    {
      foreignKeyName: "ingredient_products_supplier_id_fkey"
      columns: ["supplier_id"]
isOneToOne: false
      referencedRelation: "suppliers"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "preparations_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "preparations_product_id_fkey"
      columns: ["product_id"]
isOneToOne: true
      referencedRelation: "ingredient_products"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "preparations_product_id_fkey"
      columns: ["product_id"]
isOneToOne: true
      referencedRelation: "v_ingredient_requirements"
      referencedColumns: ["ingredient_product_id"]
    },{
      foreignKeyName: "preparations_product_id_fkey"
      columns: ["product_id"]
isOneToOne: true
      referencedRelation: "v_preparation_inputs"
      referencedColumns: ["input_id"]
    },{
      foreignKeyName: "preparations_product_id_fkey"
      columns: ["product_id"]
isOneToOne: true
      referencedRelation: "v_price_heads"
      referencedColumns: ["id"]
    }
                  ]
                },"v_preparations": {
                  Row: {
                    "available": number | null,"created_at": string | null,"expiry_date": string | null,"expiry_days": number,"first_expiry": string | null,"ingredient_name": string,"inputs": Json | null,"is_active": boolean,"lot_number": string | null,"name": string,"on_hand": number | null,"organization_id": string,"product_id": string,"quantity": number | null,"recipe_id": string,"unit": Database["public"]['Enums']["unit_of_measure"],"unit_cost": number | null,"unit_price": number | null,"yield_per_batch": number
                  }
                  ComputedFields: never
                  Relationships: [
                    {
      foreignKeyName: "preparations_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "preparations_product_id_fkey"
      columns: ["product_id"]
isOneToOne: true
      referencedRelation: "ingredient_products"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "preparations_product_id_fkey"
      columns: ["product_id"]
isOneToOne: true
      referencedRelation: "v_ingredient_requirements"
      referencedColumns: ["ingredient_product_id"]
    },{
      foreignKeyName: "preparations_product_id_fkey"
      columns: ["product_id"]
isOneToOne: true
      referencedRelation: "v_preparation_inputs"
      referencedColumns: ["input_id"]
    },{
      foreignKeyName: "preparations_product_id_fkey"
      columns: ["product_id"]
isOneToOne: true
      referencedRelation: "v_price_heads"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "preparations_recipe_id_fkey"
      columns: ["recipe_id"]
isOneToOne: true
      referencedRelation: "recipes"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "preparations_recipe_id_fkey"
      columns: ["recipe_id"]
isOneToOne: true
      referencedRelation: "v_recipe_costs"
      referencedColumns: ["recipe_id"]
    },{
      foreignKeyName: "preparations_recipe_id_fkey"
      columns: ["recipe_id"]
isOneToOne: true
      referencedRelation: "v_recipe_costs_with_source"
      referencedColumns: ["recipe_id"]
    }
                  ]
                },"v_price_heads": {
                  Row: {
                    "id": string,"name": string,"organization_id": string,"source": Database["public"]['Enums']["ingredient_price_source"] | null,"unit": Database["public"]['Enums']["unit_of_measure"],"unit_price": number | null
                  }
                  ComputedFields: never
                  Relationships: [
                    {
      foreignKeyName: "ingredient_products_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    }
                  ]
                },"v_received_order_lines": {
                  Row: {
                    "ingredient_product_id": string,"line_total": number | null,"organization_id": string,"purchase_order_id": string,"quantity_ordered": number,"received_at": string | null,"supplier_id": string,"unit": Database["public"]['Enums']["unit_of_measure"],"unit_price_snapshot": number | null
                  }
                  ComputedFields: never
                  Relationships: [
                    {
      foreignKeyName: "order_line_items_ingredient_product_id_fkey"
      columns: ["ingredient_product_id"]
isOneToOne: false
      referencedRelation: "ingredient_products"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "order_line_items_ingredient_product_id_fkey"
      columns: ["ingredient_product_id"]
isOneToOne: false
      referencedRelation: "v_ingredient_requirements"
      referencedColumns: ["ingredient_product_id"]
    },{
      foreignKeyName: "order_line_items_ingredient_product_id_fkey"
      columns: ["ingredient_product_id"]
isOneToOne: false
      referencedRelation: "v_preparation_inputs"
      referencedColumns: ["input_id"]
    },{
      foreignKeyName: "order_line_items_ingredient_product_id_fkey"
      columns: ["ingredient_product_id"]
isOneToOne: false
      referencedRelation: "v_price_heads"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "purchase_orders_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "purchase_orders_supplier_id_fkey"
      columns: ["supplier_id"]
isOneToOne: false
      referencedRelation: "suppliers"
      referencedColumns: ["id"]
    }
                  ]
                },"v_recipe_cost_breakdown": {
                  Row: {
                    "ingredient_name": string,"ingredient_product_id": string,"line_cost": number | null,"organization_id": string,"price_unit": Database["public"]['Enums']["unit_of_measure"],"quantity": number,"recipe_id": string,"recipe_ingredient_id": string,"sort_order": number,"unit": Database["public"]['Enums']["unit_of_measure"],"unit_price": number | null,"vat_rate": number | null
                  }
                  ComputedFields: never
                  Relationships: [
                    {
      foreignKeyName: "recipe_ingredients_ingredient_product_id_fkey"
      columns: ["ingredient_product_id"]
isOneToOne: false
      referencedRelation: "ingredient_products"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "recipe_ingredients_ingredient_product_id_fkey"
      columns: ["ingredient_product_id"]
isOneToOne: false
      referencedRelation: "v_ingredient_requirements"
      referencedColumns: ["ingredient_product_id"]
    },{
      foreignKeyName: "recipe_ingredients_ingredient_product_id_fkey"
      columns: ["ingredient_product_id"]
isOneToOne: false
      referencedRelation: "v_preparation_inputs"
      referencedColumns: ["input_id"]
    },{
      foreignKeyName: "recipe_ingredients_ingredient_product_id_fkey"
      columns: ["ingredient_product_id"]
isOneToOne: false
      referencedRelation: "v_price_heads"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "recipe_ingredients_recipe_id_fkey"
      columns: ["recipe_id"]
isOneToOne: false
      referencedRelation: "recipes"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "recipe_ingredients_recipe_id_fkey"
      columns: ["recipe_id"]
isOneToOne: false
      referencedRelation: "v_recipe_costs"
      referencedColumns: ["recipe_id"]
    },{
      foreignKeyName: "recipe_ingredients_recipe_id_fkey"
      columns: ["recipe_id"]
isOneToOne: false
      referencedRelation: "v_recipe_costs_with_source"
      referencedColumns: ["recipe_id"]
    },{
      foreignKeyName: "recipes_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    }
                  ]
                },"v_recipe_costs": {
                  Row: {
                    "base_portions": number,"batch_cost": number | null,"category": string | null,"cost_per_portion": number | null,"emoji": string | null,"ingredient_count": number | null,"is_active": boolean,"margin_basis": string | null,"margin_cost_per_portion": number | null,"margin_pct": number | null,"name": string,"organization_id": string,"priced_ingredient_count": number | null,"recipe_id": string,"revenue_per_portion": number | null,"sell_price_per_portion": number | null,"sell_vat_rate": number | null,"vat_missing_count": number | null
                  }
                  ComputedFields: never
                  Relationships: [
                    {
      foreignKeyName: "recipes_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    }
                  ]
                },"v_recipe_costs_with_source": {
                  Row: {
                    "base_portions": number,"batch_cost": number | null,"category": string | null,"cost_per_portion": number | null,"emoji": string | null,"has_provisional_prices": boolean | null,"ingredient_count": number | null,"is_active": boolean,"margin_basis": string | null,"margin_cost_per_portion": number | null,"margin_pct": number | null,"name": string,"organization_id": string,"priced_ingredient_count": number | null,"recipe_id": string,"revenue_per_portion": number | null,"sell_price_per_portion": number | null,"sell_vat_rate": number | null,"vat_missing_count": number | null
                  }
                  ComputedFields: never
                  Relationships: [
                    {
      foreignKeyName: "recipes_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    }
                  ]
                },"v_supplier_customer_stats": {
                  Row: {
                    "customer_name": string | null,"customer_org_id": string,"delivered_count": number | null,"last_order_at": string | null,"orders_count": number | null,"supplier_org_id": string,"total_value": number | null
                  }
                  ComputedFields: never
                  Relationships: [
                    {
      foreignKeyName: "marketplace_orders_customer_org_id_fkey"
      columns: ["customer_org_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "marketplace_orders_supplier_org_id_fkey"
      columns: ["supplier_org_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    }
                  ]
                },"v_supplier_monthly_sales": {
                  Row: {
                    "customers_count": number | null,"month": string | null,"orders_count": number | null,"supplier_org_id": string,"total_value": number | null
                  }
                  ComputedFields: never
                  Relationships: [
                    {
      foreignKeyName: "marketplace_orders_supplier_org_id_fkey"
      columns: ["supplier_org_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    }
                  ]
                },"v_supplier_product_sales": {
                  Row: {
                    "catalog_item_id": string | null,"customers_count": number | null,"last_ordered_at": string | null,"name_snapshot": string,"orders_count": number | null,"supplier_org_id": string,"total_quantity": number | null,"total_revenue": number | null,"unit": Database["public"]['Enums']["unit_of_measure"]
                  }
                  ComputedFields: never
                  Relationships: [
                    {
      foreignKeyName: "marketplace_order_lines_catalog_item_id_fkey"
      columns: ["catalog_item_id"]
isOneToOne: false
      referencedRelation: "supplier_catalog_items"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "marketplace_orders_supplier_org_id_fkey"
      columns: ["supplier_org_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    }
                  ]
                }
          }
          Functions: {
            "add_practice_supplier":
{ Args: { "p_email": string,"p_name": string,"p_notes": string,"p_phone": string,"p_receipt_id": string }; Returns: Json
                           },
"allergen_context":
{ Args: { "org": string,"product": string,"recipe": string }; Returns: string
                           },
"allergen_evidence":
{ Args: { "consumed": Json,"org": string,"path"?: (string)[],"recipe": string,"shared"?: (string)[] }; Returns: Json
                           },
"allocate_stock_exit":
{ Args: { "p_batch_id": string,"p_ingredient": string,"p_movement": string,"p_org": string,"p_qty": number,"p_require_lot": boolean,"p_unit": Database["public"]['Enums']["unit_of_measure"] }; Returns: Json
                           },
"analytics_demand":
{ Args: { "p_from": string,"p_target": string,"p_to": string }; Returns: Json
                           },
"analytics_period":
{ Args: { "p_from": string,"p_to": string }; Returns: Json
                           },
"analytics_products":
{ Args: { "p_from": string,"p_ids": (string)[],"p_limit": number,"p_to": string }; Returns: {
              "linked": boolean,"product_name": string,"quantity": number,"receipts": number,"recipe_id": string,"unit": string
            }[]
                           },
"analytics_sales_days":
{ Args: { "p_from": string,"p_to": string }; Returns: {
              "day": string,"known_at": string,"missing_closures": number,"pending_returns": number,"summary": Json
            }[]
                           },
"append_plan_report":
{ Args: { "addition": Json,"previous": Json }; Returns: Json
                           },
"apply_receipt_scan":
{ Args: { "p_plan": Json,"p_receipt_id": string,"p_scan_key": string }; Returns: Json
                           },
"archive_stale_draft_receipts":
{ Args: { "p_max_age_days"?: number }; Returns: number
                           },
"assert_org_is_supplier":
{ Args: { "p_org_id": string }; Returns: undefined
                           },
"assert_org_writer":
{ Args: { "p_action": string }; Returns: undefined
                           },
"assign_ingredient_batch":
{ Args: { "p_expiry": string,"p_lot": string,"p_notes": string,"p_order": string,"p_product": string,"p_quantity": number,"p_unit": Database["public"]['Enums']["unit_of_measure"] }; Returns: string
                           },
"attach_receipt_document":
{ Args: { "p_document_id": string,"p_receipt_id": string }; Returns: boolean
                           },
"backfill_ingredient_price_events":
{ Args: Record<PropertyKey, never>; Returns: number
                           },
"begin_order_dispatch":
{ Args: { "p_note"?: string,"p_order_id": string }; Returns: {
              "dispatch_id": string,"should_dispatch": boolean
            }[]
                           },
"channel_link_claim":
{ Args: { "p_channel": string,"p_code_hash": string,"p_display_hint": string,"p_phone_number_id": string,"p_wa_phone": string,"p_wa_user_id": string }; Returns: Json
                           },
"channel_link_revoke":
{ Args: { "p_channel": string }; Returns: number
                           },
"channel_link_start":
{ Args: { "p_channel": string,"p_code_hash": string }; Returns: Json
                           },
"channel_link_status":
{ Args: { "p_channel": string }; Returns: Json
                           },
"check_initial_stock_ddt":
{ Args: { "p_command": Json,"p_receipt": string }; Returns: undefined
                           },
"check_pos_retry":
{ Args: { "p_event": string,"p_org": string,"p_payload": Json }; Returns: string
                           },
"close_counter_batch":
{ Args: { "p_lines": Json,"p_notes"?: string }; Returns: Json
                           },
"command_replay":
{ Args: { "p_hash": string,"p_key": string,"p_org": string,"p_scope": string }; Returns: Json
                           },
"command_store":
{ Args: { "p_hash": string,"p_key": string,"p_org": string,"p_result": Json,"p_scope": string }; Returns: undefined
                           },
"complete_customer_prices":
{ Args: { "p_items": Json,"p_order_id": string,"p_request_key": string }; Returns: Json
                           },
"complete_distinct_receipt":
{ Args: { "p_new"?: boolean,"p_receipt_id": string,"p_review": string }; Returns: Database["public"]['Enums']["receipt_status"]
                           },
"complete_production_plan":
{ Args: { "p_actuals"?: Json,"p_plan_id": string,"p_request_key"?: string }; Returns: Json
                           },
"complete_production_plan_measured":
{ Args: { "p_actuals"?: Json,"p_plan_id": string,"p_request_key"?: string,"p_usage": Json }; Returns: Json
                           },
"complete_purchase_receipt":
{ Args: { "p_receipt_id": string }; Returns: Database["public"]['Enums']["receipt_status"]
                           },
"configure_preparation":
{ Args: { "p_days": number,"p_recipe": string,"p_unit": Database["public"]['Enums']["unit_of_measure"],"p_yield": number }; Returns: string
                           },
"confirm_invoice_vat":
{ Args: { "p_document_id": string,"p_expected": Json,"p_rows": Json }; Returns: boolean
                           },
"connect_supplier_by_key_hash":
{ Args: { "p_key_hash": string }; Returns: string
                           },
"cover_customer_order":
{ Args: { "p_order_id": string,"p_org": string }; Returns: Json
                           },
"create_customer_order":
{ Args: { "p_customer_email": string,"p_customer_name": string,"p_customer_phone": string,"p_deposit_paid": number,"p_items": Json,"p_notes": string,"p_pickup_date": string,"p_pickup_time": string }; Returns: string
                           } |
{ Args: { "p_customer_email": string,"p_customer_name": string,"p_customer_phone": string,"p_deposit_paid": number,"p_items": Json,"p_notes": string,"p_pickup_date": string,"p_pickup_time": string,"p_request_key": string }; Returns: Json
                           },
"create_organization":
{ Args: { "p_account_type"?: Database["public"]['Enums']["account_type"],"p_city"?: string,"p_email"?: string,"p_name": string,"p_slug": string }; Returns: {
              "member_id": string,"organization_id": string
            }[]
                           },
"create_purchase_order":
{ Args: { "p_expected_date": string,"p_history_note"?: string,"p_lines": Json,"p_notes": string,"p_order_date": string,"p_organization_id": string,"p_supplier_id": string }; Returns: string
                           },
"create_recipe_with_lines":
{ Args: { "p_header": Json,"p_lines": Json,"p_org": string }; Returns: string
                           },
"current_account_type":
{ Args: Record<PropertyKey, never>; Returns: Database["public"]['Enums']["account_type"]
                           },
"current_org_role":
{ Args: Record<PropertyKey, never>; Returns: Database["public"]['Enums']["org_role"]
                           },
"current_organization_id":
{ Args: Record<PropertyKey, never>; Returns: string
                           },
"customer_items_total":
{ Args: { "p_items": Json,"p_org": string,"p_quote": boolean }; Returns: number
                           },
"ddt_prices":
{ Args: { "p_document_id": string,"p_expected"?: string,"p_request_key"?: string }; Returns: Json
                           },
"decide_customer_quote":
{ Args: { "p_accept": boolean,"p_id": string,"p_request_key": string,"p_revision": number }; Returns: Json
                           },
"discard_work_draft":
{ Args: { "p_kind": string,"p_scope"?: string,"p_seq"?: number,"p_writer_id"?: string }; Returns: boolean
                           },
"document_pack_history":
{ Args: { "p_codes": (string)[],"p_supplier": string }; Returns: {
              "item": Json
            }[]
                           },
"edit_ingredient":
{ Args: { "p_expected_updated_at": string,"p_ingredient_product_id": string,"p_patch": Json }; Returns: string
                           },
"effective_vat_regime":
{ Args: { "p_legal_form": string,"p_regime": string }; Returns: string
                           },
"expense_history":
{ Args: { "p_month": string }; Returns: {
              "amounts": Json,"created_at": string,"estimated": boolean,"regime": string,"revision": number
            }[]
                           },
"expense_owner":
{ Args: { "p_aggregate": boolean }; Returns: string
                           },
"find_delivery_note_receipt":
{ Args: { "p_date": string,"p_number": string,"p_supplier_id": string }; Returns: string
                           },
"get_my_work_draft":
{ Args: { "p_kind": string,"p_scope"?: string }; Returns: {
              "created_at": string,"id": string,"kind": string,"open_row": string,"owner_id": string,"payload": Json,"request_key": string,"updated_at": string
            }[]
                           },
"ingest_sale":
{ Args: { "p_payload": Json }; Returns: string
                           },
"ingest_sale_system":
{ Args: { "p_org": string,"p_payload": Json }; Returns: string
                           },
"ingest_sale_with_effect":
{ Args: { "p_org"?: string,"p_payload": Json }; Returns: Json
                           },
"ingredient_price_head_date":
{ Args: { "p_ingredient_product_id": string }; Returns: string
                           },
"ingredient_price_head_dates":
{ Args: { "p_ingredient_product_ids": (string)[] }; Returns: {
              "head_date": string,"ingredient_product_id": string
            }[]
                           },
"is_direct_client_write":
{ Args: Record<PropertyKey, never>; Returns: boolean
                           },
"is_org_owner":
{ Args: Record<PropertyKey, never>; Returns: boolean
                           },
"last_reconciliation_check":
{ Args: Record<PropertyKey, never>; Returns: {
              "org_anomalies": number,"ran_at": string
            }[]
                           },
"link_shared_receipt":
{ Args: { "p_order_id": string,"p_receipt_id": string }; Returns: string
                           },
"make_preparation":
{ Args: { "p_actual": number,"p_doses": number,"p_expected": string,"p_key": string,"p_recipe": string }; Returns: Json
                           },
"make_preparation_measured":
{ Args: { "p_actual": number,"p_doses": number,"p_expected": string,"p_key": string,"p_recipe": string,"p_usage": Json }; Returns: Json
                           },
"mark_order_sent":
{ Args: { "p_note"?: string,"p_order_id": string,"p_outcome": string }; Returns: undefined
                           },
"marketplace_order_actor_for_transition":
{ Args: { "p_from": Database["public"]['Enums']["marketplace_order_status"],"p_to": Database["public"]['Enums']["marketplace_order_status"] }; Returns: Database["public"]['Enums']["account_type"]
                           },
"move_plan_items":
{ Args: { "p_command": Json,"p_request_key": string }; Returns: string
                           },
"open_receipt_for_order":
{ Args: { "p_ddt_date"?: string,"p_ddt_number"?: string,"p_mode"?: Database["public"]['Enums']["receipt_mode"],"p_notes"?: string,"p_order_id": string }; Returns: string
                           },
"place_marketplace_order":
{ Args: { "p_connection_id": string,"p_idempotency_key"?: string,"p_lines": Json,"p_notes"?: string }; Returns: string
                           },
"plan_customer_order":
{ Args: { "p_order_id": string,"p_request_key": string }; Returns: Json
                           },
"portal_confirm_order":
{ Args: { "p_order": string,"p_org": string,"p_supplier": string,"p_supplier_name": string }; Returns: undefined
                           },
"pos_event_time":
{ Args: { "stamp": string }; Returns: string
                           },
"post_production_items":
{ Args: { "p_items": Json,"p_org": string,"p_plan_id": string,"p_user": string }; Returns: Json
                           },
"post_receipt_lines":
{ Args: { "p_line_ids": (string)[],"p_receipt_id": string }; Returns: Database["public"]['Enums']["receipt_status"]
                           },
"prepare_initial_stock_ddt":
{ Args: { "p_command": Json,"p_receipt": string }; Returns: undefined
                           },
"prepare_shared_arrival":
{ Args: { "p_links": Json,"p_order_id": string,"p_receipt_id"?: string }; Returns: string
                           },
"prepare_shared_receipt":
{ Args: { "p_links": Json,"p_order_id": string }; Returns: string
                           },
"production_recipe_version":
{ Args: { "org": string,"recipe": string }; Returns: Json
                           },
"production_usage_period":
{ Args: { "p_from": string,"p_to": string }; Returns: Json
                           },
"production_versions":
{ Args: { "p_plan"?: string,"p_recipe"?: string }; Returns: Json
                           },
"purge_expired_work_drafts":
{ Args: Record<PropertyKey, never>; Returns: number
                           },
"quick_produce":
{ Args: { "p_actual_output"?: number,"p_batch_count": number,"p_expected_fingerprint"?: string,"p_plan_date"?: string,"p_recipe_id": string,"p_request_key"?: string }; Returns: Json
                           },
"quick_produce_measured":
{ Args: { "p_actual_output"?: number,"p_batch_count": number,"p_expected_fingerprint"?: string,"p_plan_date"?: string,"p_recipe_id": string,"p_request_key"?: string,"p_usage": Json }; Returns: Json
                           },
"read_allergen_review":
{ Args: { "p_id": string,"p_recipe": boolean }; Returns: Json
                           },
"receipt_line_state":
{ Args: { "p_line_id": string }; Returns: string
                           },
"receipt_line_states":
{ Args: { "p_receipt_id": string }; Returns: {
              "line_id": string,"state": string
            }[]
                           },
"receipt_repeat_preview":
{ Args: { "p_day": string,"p_lines"?: Json,"p_number"?: string,"p_receipt"?: string,"p_supplier": string }; Returns: Json
                           },
"receive_delivery_note":
{ Args: { "p_command": Json,"p_request_key"?: string }; Returns: Json
                           },
"receive_distinct_delivery_note":
{ Args: { "p_command": Json,"p_request_key"?: string,"p_review": string }; Returns: Json
                           },
"receive_distinct_marketplace_order":
{ Args: { "p_order_id": string,"p_review": string }; Returns: string
                           },
"receive_in_full":
{ Args: { "p_order_id"?: string,"p_receipt_id"?: string,"p_review"?: string }; Returns: Database["public"]['Enums']["receipt_status"]
                           },
"receive_invoice_items":
{ Args: { "p_command": Json,"p_request_key": string }; Returns: Json
                           },
"receive_marketplace_order":
{ Args: { "p_order_id": string }; Returns: string
                           },
"receive_purchase_order":
{ Args: { "p_order_id": string }; Returns: undefined
                           },
"recipe_allergen_preview":
{ Args: { "p_id": string }; Returns: Json
                           },
"recipe_fingerprint_for":
{ Args: { "p_org": string,"p_recipe_id": string }; Returns: string
                           },
"recipe_production_fingerprint":
{ Args: { "p_recipe_id": string }; Returns: string
                           },
"reconcile_inventory_lots":
{ Args: { "p_add"?: Json,"p_expected": number,"p_key": string,"p_lots": Json,"p_product": string,"p_reason": string }; Returns: Json
                           },
"record_customer_payment":
{ Args: { "p_amount": number,"p_expected_paid": number,"p_kind": string,"p_order_id": string,"p_request_key": string }; Returns: Json
                           },
"record_demand_observation":
{ Args: { "p_day": string,"p_gaps": Json,"p_key": string,"p_recipes": (string)[],"p_state": string }; Returns: number
                           },
"record_finished_goods_waste":
{ Args: { "p_notes"?: string,"p_quantity": number,"p_recipe_id": string,"p_request_key"?: string }; Returns: string
                           },
"record_ingredient_price":
{ Args: { "p_allow_late"?: boolean,"p_ingredient_product_id": string,"p_notes"?: string,"p_source": Database["public"]['Enums']["ingredient_price_source"],"p_source_id"?: string,"p_unit": Database["public"]['Enums']["unit_of_measure"],"p_unit_price": number }; Returns: string
                           },
"record_ingredient_price_event":
{ Args: { "p_ingredient_product_id": string,"p_notes": string,"p_org": string,"p_recorded_by": string,"p_source": Database["public"]['Enums']["ingredient_price_source"],"p_source_id": string,"p_unit": Database["public"]['Enums']["unit_of_measure"],"p_unit_price": number }; Returns: string
                           },
"record_inventory_count":
{ Args: { "p_counted": number,"p_expected_balance"?: number,"p_ingredient_product_id": string,"p_notes"?: string,"p_request_key"?: string,"p_unit": Database["public"]['Enums']["unit_of_measure"] }; Returns: Json
                           },
"record_inventory_movement":
{ Args: { "p_ingredient_product_id": string,"p_movement_type": Database["public"]['Enums']["movement_type"],"p_notes"?: string,"p_quantity_delta": number,"p_reference_id"?: string,"p_reference_type"?: string,"p_unit": Database["public"]['Enums']["unit_of_measure"] }; Returns: string
                           },
"record_inventory_movement_once":
{ Args: { "p_ingredient_product_id": string,"p_movement_type": Database["public"]['Enums']["movement_type"],"p_notes"?: string,"p_quantity_delta": number,"p_reference_id"?: string,"p_reference_type"?: string,"p_request_key": string,"p_unit": Database["public"]['Enums']["unit_of_measure"] }; Returns: string
                           },
"record_order_dispatch":
{ Args: { "p_dispatch_id": string,"p_note"?: string,"p_order_id": string,"p_outcome": string }; Returns: undefined
                           },
"record_pos_day_closure":
{ Args: { "p_day": string,"p_first": string,"p_last": string,"p_org": string,"p_provider": string,"p_raw": Json,"p_receipts": number,"p_store": string,"p_total_cents": number }; Returns: string
                           },
"record_stock_exit":
{ Args: { "p_batch_id"?: string,"p_ingredient_product_id": string,"p_kind": string,"p_notes"?: string,"p_quantity": number,"p_request_key"?: string,"p_unit": Database["public"]['Enums']["unit_of_measure"] }; Returns: Json
                           },
"register_pickup_sale":
{ Args: { "p_collect": number,"p_expected_paid": number,"p_order_id": string,"p_payload": Json,"p_request_key": string }; Returns: Json
                           },
"relink_sale_lines":
{ Args: { "p_lines": Json,"p_sale_id": string }; Returns: number
                           },
"replace_recipe_lines":
{ Args: { "p_header"?: Json,"p_lines": Json,"p_recipe": string }; Returns: undefined
                           },
"reporting_orders_overview":
{ Args: { "p_organization_id": string }; Returns: Json
                           },
"reporting_stock_overview":
{ Args: { "p_organization_id": string }; Returns: Json
                           },
"request_channel":
{ Args: Record<PropertyKey, never>; Returns: string
                           },
"retry_order_dispatch":
{ Args: { "p_order_id": string }; Returns: {
              "dispatch_id": string,"should_dispatch": boolean
            }[]
                           },
"reverse_sale":
{ Args: { "p_sale_id": string }; Returns: string
                           },
"reverse_sale_system":
{ Args: { "p_org": string,"p_sale_id": string }; Returns: string
                           },
"review_shared_arrival":
{ Args: { "p_links": Json,"p_order_id": string,"p_receipt_id"?: string,"p_review": Json }; Returns: string
                           },
"rotate_pos_webhook_secret":
{ Args: { "p_config_id": string }; Returns: number
                           },
"rotate_supplier_portal_token":
{ Args: { "p_supplier_id": string }; Returns: number
                           },
"run_expiry_alerts_job":
{ Args: Record<PropertyKey, never>; Returns: number
                           },
"run_nightly_reconciliation":
{ Args: Record<PropertyKey, never>; Returns: Json
                           },
"sales_daily":
{ Args: { "p_from": string,"p_to": string }; Returns: {
              "amount_missing": number,"closure_amount": number,"closure_receipts": number,"coverage": string,"day": string,"gross_amount": number,"manual_receipts": number,"missing_receipts": number,"net_amount": number,"pending_events": number,"pos_receipts": number,"receipts": number,"reversed_amount": number,"reversed_receipts": number,"units_linked": number,"units_unlinked": number
            }[]
                           },
"sales_for_day":
{ Args: { "p_day": string,"p_limit"?: number,"p_offset"?: number }; Returns: {
              "created_at": string,
"created_by": string | null,
"customer_id": string | null,
"external_sale_id": string,
"external_store_id": string,
"id": string,
"notes": string | null,
"organization_id": string,
"sold_at": string,
"source": string,
"status": Database["public"]['Enums']["sale_status"],
"total_amount": number | null,
"updated_at": string
            }[]
                          SetofOptions: {
        from: "*"
        to: "sales"
        isOneToOne: false
        isSetofReturn: true
      } },
"sales_top_products":
{ Args: { "p_from": string,"p_limit"?: number,"p_to": string }; Returns: {
              "linked": boolean,"product_name": string,"quantity": number,"receipts": number,"recipe_id": string
            }[]
                           },
"save_allergen_review":
{ Args: { "p_composition"?: string,"p_contains": (string)[],"p_days"?: number,"p_id": string,"p_recipe": boolean,"p_reviewed": boolean,"p_revision": string,"p_source"?: string,"p_traces": (string)[] }; Returns: undefined
                           },
"save_customer_quote":
{ Args: { "p_id": string,"p_input": Json,"p_request_key": string,"p_revision": number }; Returns: Json
                           },
"save_expense_month":
{ Args: { "p_amounts": Json,"p_estimated": boolean,"p_month": string,"p_regime": string,"p_revision": number }; Returns: number
                           },
"save_oven_profile":
{ Args: { "p_recipe_id": string,"p_values": Json }; Returns: Json
                           },
"save_production_plan":
{ Args: { "p_items": Json,"p_notes": string,"p_plan_date": string,"p_plan_id": string }; Returns: string
                           } |
{ Args: { "p_items": Json,"p_notes": string,"p_plan_date": string,"p_plan_id": string,"p_request_key": string }; Returns: Json
                           },
"save_work_draft":
{ Args: { "p_kind": string,"p_open_row"?: string,"p_payload": Json,"p_request_key"?: string,"p_scope": string,"p_seq"?: number,"p_writer_id"?: string }; Returns: Json
                           },
"set_order_status":
{ Args: { "p_note"?: string,"p_order_id": string,"p_to_status": Database["public"]['Enums']["order_status"] }; Returns: undefined
                           },
"set_receipt_supplier":
{ Args: { "p_receipt_id": string,"p_supplier_id": string }; Returns: Json
                           },
"set_sales_regime":
{ Args: { "p_regime": string }; Returns: Json
                           },
"set_supplier_item_link":
{ Args: { "p_ingredient_product_id": string,"p_item_code": string,"p_item_description": string,"p_item_key": string,"p_supplier_id": string }; Returns: undefined
                           },
"shared_receipt_candidates":
{ Args: { "p_order_id": string }; Returns: {
              "doc_number": string,"posted_items": Json,"receipt_day": string,"receipt_id": string,"receipt_version": string
            }[]
                           },
"supplier_item_link_upsert":
{ Args: { "p_code": string,"p_description": string,"p_key": string,"p_org": string,"p_product": string,"p_supplier": string }; Returns: undefined
                           },
"team_assert_owner":
{ Args: { "p_lock": boolean }; Returns: string
                           },
"team_invite_accept":
{ Args: { "p_token_hash": string }; Returns: Json
                           },
"team_invite_create":
{ Args: { "p_email": string,"p_role": Database["public"]['Enums']["org_role"],"p_token_hash": string }; Returns: Json
                           },
"team_invite_preview":
{ Args: { "p_token_hash": string }; Returns: Json
                           },
"team_invite_revoke":
{ Args: { "p_invite_id": string }; Returns: undefined
                           },
"team_member_remove":
{ Args: { "p_user_id": string }; Returns: undefined
                           },
"team_member_revoke_link":
{ Args: { "p_link_id": string }; Returns: undefined
                           },
"team_member_set_role":
{ Args: { "p_role": Database["public"]['Enums']["org_role"],"p_user_id": string }; Returns: undefined
                           },
"team_overview":
{ Args: Record<PropertyKey, never>; Returns: Json
                           },
"unit_conversion_factor":
{ Args: { "p_from": Database["public"]['Enums']["unit_of_measure"],"p_to": Database["public"]['Enums']["unit_of_measure"] }; Returns: number
                           },
"vat_monthly":
{ Args: { "p_from": string,"p_to": string }; Returns: {
              "gross": number,"items": number,"month": string,"recipe_rate_gross": number,"side": string,"tax": number,"taxable": number,"vat_nature": string,"vat_rate": number
            }[]
                           },
"whatsapp_close_links":
{ Args: { "p_link_ids": (string)[],"p_reason": string }; Returns: number
                           },
"whatsapp_link_claim":
{ Args: { "p_code_hash": string,"p_display_hint": string,"p_phone_number_id": string,"p_wa_phone": string,"p_wa_user_id": string }; Returns: Json
                           },
"whatsapp_link_revoke":
{ Args: Record<PropertyKey, never>; Returns: number
                           },
"whatsapp_link_start":
{ Args: { "p_code_hash": string }; Returns: Json
                           },
"whatsapp_link_status":
{ Args: Record<PropertyKey, never>; Returns: Json
                           }
          }
          Enums: {
            "account_type": "customer"|"supplier","connection_status": "active"|"revoked","customer_order_status": "pending"|"confirmed"|"in_production"|"ready"|"delivered"|"cancelled","document_status": "received"|"matched"|"anomaly"|"archived","document_type": "order_confirmation"|"delivery_note"|"invoice"|"credit_note","ingredient_price_source": "manual"|"invoice"|"order_receipt"|"price_list"|"import"|"unknown"|"production"|"ddt_provisional","marketplace_order_status": "draft"|"submitted"|"accepted"|"in_preparation"|"shipped"|"delivered"|"cancelled","movement_type": "purchase_receipt"|"production_usage"|"manual_adjustment"|"initial_stock"|"waste"|"return_to_supplier"|"sale_deduction"|"sale_reversal"|"preparation_output","order_status": "draft"|"sent"|"confirmed"|"received"|"partial"|"cancelled","org_role": "owner"|"baker"|"viewer","plan_status": "draft"|"in_progress"|"completed"|"cancelled","receipt_line_status": "pending"|"matched"|"received"|"partial"|"discrepancy","receipt_mode": "supplier"|"bakery","receipt_status": "draft"|"expected"|"partial"|"completed"|"discrepancy"|"cancelled","sale_line_status": "deducted"|"unlinked"|"no_bom"|"unit_mismatch","sale_status": "processed"|"partially_linked"|"unlinked"|"reversed"|"void","unit_of_measure": "g"|"kg"|"ml"|"l"|"pz"|"bustina"|"foglio"
          }
          CompositeTypes: {
            [_ in never]: never
          }
        }
}

type DatabaseWithoutInternals = Omit<Database, '__InternalSupabase'>

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never = never
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
  ? (DefaultSchema["Tables"] & DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
      Row: infer R
    }
    ? R
    : never
  : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
  ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
      Insert: infer I
    }
    ? I
    : never
  : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
  ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
      Update: infer U
    }
    ? U
    : never
  : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never = never
> = DefaultSchemaEnumNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
  ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
  : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never = never
> = PublicCompositeTypeNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
  ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
  : never

export const Constants = {
  "public": {
          Enums: {
            "account_type": ["customer", "supplier"],"connection_status": ["active", "revoked"],"customer_order_status": ["pending", "confirmed", "in_production", "ready", "delivered", "cancelled"],"document_status": ["received", "matched", "anomaly", "archived"],"document_type": ["order_confirmation", "delivery_note", "invoice", "credit_note"],"ingredient_price_source": ["manual", "invoice", "order_receipt", "price_list", "import", "unknown", "production", "ddt_provisional"],"marketplace_order_status": ["draft", "submitted", "accepted", "in_preparation", "shipped", "delivered", "cancelled"],"movement_type": ["purchase_receipt", "production_usage", "manual_adjustment", "initial_stock", "waste", "return_to_supplier", "sale_deduction", "sale_reversal", "preparation_output"],"order_status": ["draft", "sent", "confirmed", "received", "partial", "cancelled"],"org_role": ["owner", "baker", "viewer"],"plan_status": ["draft", "in_progress", "completed", "cancelled"],"receipt_line_status": ["pending", "matched", "received", "partial", "discrepancy"],"receipt_mode": ["supplier", "bakery"],"receipt_status": ["draft", "expected", "partial", "completed", "discrepancy", "cancelled"],"sale_line_status": ["deducted", "unlinked", "no_bom", "unit_mismatch"],"sale_status": ["processed", "partially_linked", "unlinked", "reversed", "void"],"unit_of_measure": ["g", "kg", "ml", "l", "pz", "bustina", "foglio"]
          }
        }
} as const
