export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: "14.5"
  }
  public: {
    Tables: {
      vloz_supplier_evidence: {
        Row: { id:string; company_id:string; report_id:string; credit_index:number; source_key:string; title_id:string; applied_cents:number; source_cents:number; source_date:string; reference:string; created_by:string; created_at:string; revoked_at:string|null; revoked_by:string|null }
        Insert: { id?:string; company_id:string; report_id:string; credit_index:number; source_key:string; title_id:string; applied_cents:number; source_cents:number; source_date:string; reference:string; created_by:string; created_at?:string; revoked_at?:string|null; revoked_by?:string|null }
        Update: { revoked_at?:string|null; revoked_by?:string|null }
        Relationships: []
      }
      acquirer_bank_links: {
        Row: { id:string; company_id:string; bank_entry_id:string; period:string; scope:string; source_key:string; provider:string; source_date:string; expected_cents:number; created_by:string; created_at:string; revoked_at:string|null; revoked_by:string|null }
        Insert: { id?:string; company_id:string; bank_entry_id:string; period:string; scope:string; source_key:string; provider:string; source_date:string; expected_cents:number; created_by:string; created_at?:string; revoked_at?:string|null; revoked_by?:string|null }
        Update: { revoked_at?:string|null; revoked_by?:string|null }
        Relationships: []
      }
      acquirer_reconciliation_reports: {
        Row: { id: string; company_id: string; created_by: string; created_at: string; file_name: string; file_sha256: string; kind: string; scope: string; period: string; report: Json }
        Insert: { id?: string; company_id: string; created_by: string; created_at?: string; file_name: string; file_sha256: string; kind: string; scope: string; period: string; report: Json }
        Update: { report?: Json }
        Relationships: [{
          foreignKeyName: "acquirer_reconciliation_reports_company_id_fkey"
          columns: ["company_id"]
          isOneToOne: false
          referencedRelation: "companies"
          referencedColumns: ["id"]
        }]
      }
      bank_accounts: {
        Row: {
          color: string | null
          company_id: string
          created_at: string
          id: string
          initial_balance_cents: number
          statement_identity_key: string | null
          statement_bank: string | null
          statement_branch: string | null
          statement_last4: string | null
          statement_holder: string | null
          statement_opening_known: boolean | null
          name: string
          type: string
          updated_at: string
        }
        Insert: {
          statement_identity_key?: string | null
          statement_bank?: string | null
          statement_branch?: string | null
          statement_last4?: string | null
          statement_holder?: string | null
          statement_opening_known?: boolean | null
          color?: string | null
          company_id: string
          created_at?: string
          id?: string
          initial_balance_cents?: number
          name: string
          type?: string
          updated_at?: string
        }
        Update: {
          statement_identity_key?: string | null
          statement_bank?: string | null
          statement_branch?: string | null
          statement_last4?: string | null
          statement_holder?: string | null
          statement_opening_known?: boolean | null
          color?: string | null
          company_id?: string
          created_at?: string
          id?: string
          initial_balance_cents?: number
          name?: string
          type?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "bank_accounts_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
        ]
      }
      bank_statement_imports: {
        Row: {
          bank_account_id: string
          closing_balance_cents: number | null
          company_id: string
          created_at: string
          created_by: string
          credit_total_cents: number
          debit_total_cents: number
          entries_count: number
          duplicate_count: number
          error: string | null
          file_format: string
          file_name: string
          file_sha256: string
          id: string
          opening_balance_cents: number | null
          period_end: string | null
          period_start: string | null
          status: string
          updated_at: string
        }
        Insert: {
          bank_account_id: string
          closing_balance_cents?: number | null
          company_id: string
          created_at?: string
          created_by: string
          credit_total_cents?: number
          debit_total_cents?: number
          entries_count?: number
          duplicate_count?: number
          error?: string | null
          file_format: string
          file_name: string
          file_sha256: string
          id?: string
          opening_balance_cents?: number | null
          period_end?: string | null
          period_start?: string | null
          status?: string
          updated_at?: string
        }
        Update: {
          bank_account_id?: string
          closing_balance_cents?: number | null
          company_id?: string
          created_at?: string
          created_by?: string
          credit_total_cents?: number
          debit_total_cents?: number
          entries_count?: number
          duplicate_count?: number
          error?: string | null
          file_format?: string
          file_name?: string
          file_sha256?: string
          id?: string
          opening_balance_cents?: number | null
          period_end?: string | null
          period_start?: string | null
          status?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "bank_statement_imports_bank_account_id_fkey"
            columns: ["bank_account_id"]
            isOneToOne: false
            referencedRelation: "bank_accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "bank_statement_imports_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
        ]
      }
      bank_statement_entries: {
        Row: {
          amount_cents: number
          bank_account_id: string
          balance_cents: number | null
          company_id: string
          created_at: string
          description: string
          expected_rate_bps: number | null
          external_id: string | null
          fee_base_amount_cents: number | null
          fee_provider: string | null
          fee_amount_cents: number
          fee_transaction_id: string | null
          fee_type: string | null
          fingerprint: string
          grouped_transaction_count: number
          id: string
          import_id: string
          match_confidence: number | null
          match_method: string | null
          matched_at: string | null
          matched_by: string | null
          matched_transaction_id: string | null
          posted_at: string
          raw_data: Json
          reconciliation_status: string
          reference: string | null
        }
        Insert: {
          amount_cents: number
          bank_account_id: string
          balance_cents?: number | null
          company_id: string
          created_at?: string
          description: string
          expected_rate_bps?: number | null
          external_id?: string | null
          fee_base_amount_cents?: number | null
          fee_provider?: string | null
          fee_amount_cents?: number
          fee_transaction_id?: string | null
          fee_type?: string | null
          fingerprint: string
          grouped_transaction_count?: number
          id?: string
          import_id: string
          match_confidence?: number | null
          match_method?: string | null
          matched_at?: string | null
          matched_by?: string | null
          matched_transaction_id?: string | null
          posted_at: string
          raw_data?: Json
          reconciliation_status?: string
          reference?: string | null
        }
        Update: {
          amount_cents?: number
          bank_account_id?: string
          balance_cents?: number | null
          company_id?: string
          created_at?: string
          description?: string
          expected_rate_bps?: number | null
          external_id?: string | null
          fee_base_amount_cents?: number | null
          fee_provider?: string | null
          fee_amount_cents?: number
          fee_transaction_id?: string | null
          fee_type?: string | null
          fingerprint?: string
          grouped_transaction_count?: number
          id?: string
          import_id?: string
          match_confidence?: number | null
          match_method?: string | null
          matched_at?: string | null
          matched_by?: string | null
          matched_transaction_id?: string | null
          posted_at?: string
          raw_data?: Json
          reconciliation_status?: string
          reference?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "bank_statement_entries_bank_account_id_fkey"
            columns: ["bank_account_id"]
            isOneToOne: false
            referencedRelation: "bank_accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "bank_statement_entries_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "bank_statement_entries_import_id_fkey"
            columns: ["import_id"]
            isOneToOne: false
            referencedRelation: "bank_statement_imports"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "bank_statement_entries_matched_transaction_id_fkey"
            columns: ["matched_transaction_id"]
            isOneToOne: false
            referencedRelation: "transactions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "bank_statement_entries_fee_transaction_id_fkey"
            columns: ["fee_transaction_id"]
            isOneToOne: false
            referencedRelation: "transactions"
            referencedColumns: ["id"]
          },
        ]
      }
      bank_statement_group_links: {
        Row: {
          id: string
          group_id: string
          company_id: string
          entry_id: string
          transaction_id: string
          amount_cents: number
          previous_bank_account_id: string | null
          review_note: string
          confirmed_at: string
          confirmed_by: string
          revoked_at: string | null
          revoked_by: string | null
        }
        Insert: never
        Update: never
        Relationships: []
      }
      categories: {
        Row: {
          account_class: Database["public"]["Enums"]["account_class"] | null
          codigo: string | null
          company_id: string
          created_at: string
          dre_group: Database["public"]["Enums"]["dre_group"]
          dre_line: Database["public"]["Enums"]["dre_line"] | null
          id: string
          is_balance_sheet: boolean
          kind: Database["public"]["Enums"]["category_kind"]
          name: string
          ordem: number
          parent_id: string | null
        }
        Insert: {
          account_class?: Database["public"]["Enums"]["account_class"] | null
          codigo?: string | null
          company_id: string
          created_at?: string
          dre_group: Database["public"]["Enums"]["dre_group"]
          dre_line?: Database["public"]["Enums"]["dre_line"] | null
          id?: string
          is_balance_sheet?: boolean
          kind: Database["public"]["Enums"]["category_kind"]
          name: string
          ordem?: number
          parent_id?: string | null
        }
        Update: {
          account_class?: Database["public"]["Enums"]["account_class"] | null
          codigo?: string | null
          company_id?: string
          created_at?: string
          dre_group?: Database["public"]["Enums"]["dre_group"]
          dre_line?: Database["public"]["Enums"]["dre_line"] | null
          id?: string
          is_balance_sheet?: boolean
          kind?: Database["public"]["Enums"]["category_kind"]
          name?: string
          ordem?: number
          parent_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "categories_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "categories_parent_id_fkey"
            columns: ["parent_id"]
            isOneToOne: false
            referencedRelation: "categories"
            referencedColumns: ["id"]
          },
        ]
      }
      companies: {
        Row: {
          created_at: string
          id: string
          name: string
          owner_id: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          id?: string
          name: string
          owner_id: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          id?: string
          name?: string
          owner_id?: string
          updated_at?: string
        }
        Relationships: []
      }
      company_invitations: {
        Row: {
          accepted_at: string | null
          accepted_by: string | null
          cancelled_at: string | null
          company_id: string
          created_at: string
          email: string | null
          expires_at: string
          id: string
          invite_type: string
          invited_at: string
          invited_by: string
          role: Database["public"]["Enums"]["app_role"]
          status: string
          token_hash: string | null
          updated_at: string
        }
        Insert: {
          accepted_at?: string | null
          accepted_by?: string | null
          cancelled_at?: string | null
          company_id: string
          created_at?: string
          email?: string | null
          expires_at?: string
          id?: string
          invite_type?: string
          invited_at?: string
          invited_by: string
          role?: Database["public"]["Enums"]["app_role"]
          status?: string
          token_hash?: string | null
          updated_at?: string
        }
        Update: {
          accepted_at?: string | null
          accepted_by?: string | null
          cancelled_at?: string | null
          company_id?: string
          created_at?: string
          email?: string | null
          expires_at?: string
          id?: string
          invite_type?: string
          invited_at?: string
          invited_by?: string
          role?: Database["public"]["Enums"]["app_role"]
          status?: string
          token_hash?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "company_invitations_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
        ]
      }
      company_members: {
        Row: {
          company_id: string
          created_at: string
          id: string
          role: Database["public"]["Enums"]["app_role"]
          user_id: string
        }
        Insert: {
          company_id: string
          created_at?: string
          id?: string
          role?: Database["public"]["Enums"]["app_role"]
          user_id: string
        }
        Update: {
          company_id?: string
          created_at?: string
          id?: string
          role?: Database["public"]["Enums"]["app_role"]
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "company_members_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
        ]
      }
      cost_centers: {
        Row: {
          color: string | null
          company_id: string
          created_at: string
          id: string
          name: string
        }
        Insert: {
          color?: string | null
          company_id: string
          created_at?: string
          id?: string
          name: string
        }
        Update: {
          color?: string | null
          company_id?: string
          created_at?: string
          id?: string
          name?: string
        }
        Relationships: [
          {
            foreignKeyName: "cost_centers_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
        ]
      }
      erp_account_mappings: {
        Row: {
          category_id: string | null
          company_id: string
          created_at: string
          default_kind: string | null
          erp_code: string
          erp_name: string | null
          id: string
          updated_at: string
        }
        Insert: {
          category_id?: string | null
          company_id: string
          created_at?: string
          default_kind?: string | null
          erp_code: string
          erp_name?: string | null
          id?: string
          updated_at?: string
        }
        Update: {
          category_id?: string | null
          company_id?: string
          created_at?: string
          default_kind?: string | null
          erp_code?: string
          erp_name?: string | null
          id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "erp_account_mappings_category_id_fkey"
            columns: ["category_id"]
            isOneToOne: false
            referencedRelation: "categories"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "erp_account_mappings_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
        ]
      }
      goals: {
        Row: {
          company_id: string
          created_at: string
          created_by: string | null
          id: string
          kind: Database["public"]["Enums"]["goal_kind"]
          month: number
          notes: string | null
          target_cents: number
          updated_at: string
          year: number
        }
        Insert: {
          company_id: string
          created_at?: string
          created_by?: string | null
          id?: string
          kind: Database["public"]["Enums"]["goal_kind"]
          month: number
          notes?: string | null
          target_cents?: number
          updated_at?: string
          year: number
        }
        Update: {
          company_id?: string
          created_at?: string
          created_by?: string | null
          id?: string
          kind?: Database["public"]["Enums"]["goal_kind"]
          month?: number
          notes?: string | null
          target_cents?: number
          updated_at?: string
          year?: number
        }
        Relationships: [
          {
            foreignKeyName: "goals_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
        ]
      }
      import_jobs: {
        Row: {
          attempts: number
          company_id: string
          created_at: string
          created_by: string
          duplicates: number
          error: string | null
          id: string
          inserted: number
          locked_at: string | null
          max_attempts: number
          payload: Json
          processed: number
          source: string
          status: string
          total: number
          updated_at: string
        }
        Insert: {
          attempts?: number
          company_id: string
          created_at?: string
          created_by: string
          duplicates?: number
          error?: string | null
          id?: string
          inserted?: number
          locked_at?: string | null
          max_attempts?: number
          payload: Json
          processed?: number
          source?: string
          status?: string
          total?: number
          updated_at?: string
        }
        Update: {
          attempts?: number
          company_id?: string
          created_at?: string
          created_by?: string
          duplicates?: number
          error?: string | null
          id?: string
          inserted?: number
          locked_at?: string | null
          max_attempts?: number
          payload?: Json
          processed?: number
          source?: string
          status?: string
          total?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "import_jobs_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
        ]
      }
      inventory_snapshots: {
        Row: {
          company_id: string
          cost_cents: number
          created_at: string
          created_by: string | null
          deleted_at: string | null
          id: string
          notes: string | null
          retail_cents: number | null
          snapshot_date: string
          updated_at: string
        }
        Insert: {
          company_id: string
          cost_cents: number
          created_at?: string
          created_by?: string | null
          deleted_at?: string | null
          id?: string
          notes?: string | null
          retail_cents?: number | null
          snapshot_date: string
          updated_at?: string
        }
        Update: {
          company_id?: string
          cost_cents?: number
          created_at?: string
          created_by?: string | null
          deleted_at?: string | null
          id?: string
          notes?: string | null
          retail_cents?: number | null
          snapshot_date?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "inventory_snapshots_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
        ]
      }
      parties: {
        Row: {
          company_id: string
          created_at: string
          document: string | null
          email: string | null
          id: string
          kind: Database["public"]["Enums"]["party_kind"]
          name: string
          phone: string | null
        }
        Insert: {
          company_id: string
          created_at?: string
          document?: string | null
          email?: string | null
          id?: string
          kind?: Database["public"]["Enums"]["party_kind"]
          name: string
          phone?: string | null
        }
        Update: {
          company_id?: string
          created_at?: string
          document?: string | null
          email?: string | null
          id?: string
          kind?: Database["public"]["Enums"]["party_kind"]
          name?: string
          phone?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "parties_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
        ]
      }
      rate_limit_buckets: {
        Row: {
          key: string
          last_refill: string
          tokens: number
          updated_at: string
        }
        Insert: {
          key: string
          last_refill?: string
          tokens: number
          updated_at?: string
        }
        Update: {
          key?: string
          last_refill?: string
          tokens?: number
          updated_at?: string
        }
        Relationships: []
      }
      sales: {
        Row: {
          company_id: string
          cost_cents: number
          created_at: string
          deleted_at: string | null
          id: string
          imported_at: string
          items_qty: number
          net_amount_cents: number
          period_end: string
          period_start: string
          returns_cents: number
          sales_qty: number
          seller_code: string | null
          seller_name: string
          source_file: string | null
          updated_at: string
        }
        Insert: {
          company_id: string
          cost_cents?: number
          created_at?: string
          deleted_at?: string | null
          id?: string
          imported_at?: string
          items_qty?: number
          net_amount_cents?: number
          period_end: string
          period_start: string
          returns_cents?: number
          sales_qty?: number
          seller_code?: string | null
          seller_name: string
          source_file?: string | null
          updated_at?: string
        }
        Update: {
          company_id?: string
          cost_cents?: number
          created_at?: string
          deleted_at?: string | null
          id?: string
          imported_at?: string
          items_qty?: number
          net_amount_cents?: number
          period_end?: string
          period_start?: string
          returns_cents?: number
          sales_qty?: number
          seller_code?: string | null
          seller_name?: string
          source_file?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "sales_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
        ]
      }
      transaction_reclassification_history: {
        Row: {
          amount_cents: number
          changed_at: string
          changed_by: string | null
          changed_by_email: string | null
          changed_by_name: string | null
          company_id: string
          competencia: string | null
          id: string
          kind: Database["public"]["Enums"]["tx_kind"]
          new_account_class: string | null
          new_category_id: string | null
          new_category_name: string | null
          new_dre_group: string | null
          new_dre_line: string | null
          new_is_balance_sheet: boolean | null
          previous_account_class: string | null
          previous_category_id: string | null
          previous_category_name: string | null
          previous_dre_group: string | null
          previous_dre_line: string | null
          previous_is_balance_sheet: boolean | null
          transaction_date: string
          transaction_description: string
          transaction_id: string
        }
        Insert: {
          amount_cents: number
          changed_at?: string
          changed_by?: string | null
          changed_by_email?: string | null
          changed_by_name?: string | null
          company_id: string
          competencia?: string | null
          id?: string
          kind: Database["public"]["Enums"]["tx_kind"]
          new_account_class?: string | null
          new_category_id?: string | null
          new_category_name?: string | null
          new_dre_group?: string | null
          new_dre_line?: string | null
          new_is_balance_sheet?: boolean | null
          previous_account_class?: string | null
          previous_category_id?: string | null
          previous_category_name?: string | null
          previous_dre_group?: string | null
          previous_dre_line?: string | null
          previous_is_balance_sheet?: boolean | null
          transaction_date: string
          transaction_description: string
          transaction_id: string
        }
        Update: {
          amount_cents?: number
          changed_at?: string
          changed_by?: string | null
          changed_by_email?: string | null
          changed_by_name?: string | null
          company_id?: string
          competencia?: string | null
          id?: string
          kind?: Database["public"]["Enums"]["tx_kind"]
          new_account_class?: string | null
          new_category_id?: string | null
          new_category_name?: string | null
          new_dre_group?: string | null
          new_dre_line?: string | null
          new_is_balance_sheet?: boolean | null
          previous_account_class?: string | null
          previous_category_id?: string | null
          previous_category_name?: string | null
          previous_dre_group?: string | null
          previous_dre_line?: string | null
          previous_is_balance_sheet?: boolean | null
          transaction_date?: string
          transaction_description?: string
          transaction_id?: string
        }
        Relationships: []
      }
      transactions: {
        Row: {
          amount_cents: number
          bank_account_id: string | null
          category_id: string | null
          company_id: string
          competencia: string
          cost_center_id: string | null
          created_at: string
          created_by: string | null
          date: string
          deleted_at: string | null
          description: string
          fingerprint: string | null
          id: string
          kind: Database["public"]["Enums"]["tx_kind"]
          notes: string | null
          paid_at: string | null
          party_id: string | null
          payment_method: Database["public"]["Enums"]["payment_method"] | null
          status: Database["public"]["Enums"]["tx_status"]
          updated_at: string
        }
        Insert: {
          amount_cents: number
          bank_account_id?: string | null
          category_id?: string | null
          company_id: string
          competencia?: string
          cost_center_id?: string | null
          created_at?: string
          created_by?: string | null
          date: string
          deleted_at?: string | null
          description: string
          fingerprint?: string | null
          id?: string
          kind: Database["public"]["Enums"]["tx_kind"]
          notes?: string | null
          paid_at?: string | null
          party_id?: string | null
          payment_method?: Database["public"]["Enums"]["payment_method"] | null
          status?: Database["public"]["Enums"]["tx_status"]
          updated_at?: string
        }
        Update: {
          amount_cents?: number
          bank_account_id?: string | null
          category_id?: string | null
          company_id?: string
          competencia?: string
          cost_center_id?: string | null
          created_at?: string
          created_by?: string | null
          date?: string
          deleted_at?: string | null
          description?: string
          fingerprint?: string | null
          id?: string
          kind?: Database["public"]["Enums"]["tx_kind"]
          notes?: string | null
          paid_at?: string | null
          party_id?: string | null
          payment_method?: Database["public"]["Enums"]["payment_method"] | null
          status?: Database["public"]["Enums"]["tx_status"]
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "transactions_bank_account_id_fkey"
            columns: ["bank_account_id"]
            isOneToOne: false
            referencedRelation: "bank_accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "transactions_category_id_fkey"
            columns: ["category_id"]
            isOneToOne: false
            referencedRelation: "categories"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "transactions_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "transactions_cost_center_id_fkey"
            columns: ["cost_center_id"]
            isOneToOne: false
            referencedRelation: "cost_centers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "transactions_party_id_fkey"
            columns: ["party_id"]
            isOneToOne: false
            referencedRelation: "parties"
            referencedColumns: ["id"]
          },
        ]
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      preview_grouped_bank_queue: { Args: { p_company_id: string; p_month: string }; Returns: Json }
      preview_grouped_bank_payment: { Args: { p_company_id: string; p_entry_id: string }; Returns: Json }
      confirm_grouped_bank_payment: { Args: { p_company_id: string; p_entry_id: string; p_transaction_ids: string[]; p_review_note: string }; Returns: number }
      revoke_grouped_bank_payment: { Args: { p_company_id: string; p_entry_id: string }; Returns: number }
      preview_erp_batch_context: { Args: { p_company_id: string; p_month: string }; Returns: Json }
      preview_bank_statement_batch: { Args: { p_company_id: string; p_month: string }; Returns: Json }
      confirm_bank_statement_batch: { Args: { p_company_id: string; p_month: string; p_pairs: Json }; Returns: number }
      accept_link_invitation: { Args: { _token_hash: string }; Returns: string }
      consume_rate_limit: {
        Args: {
          _capacity: number
          _cost?: number
          _key: string
          _refill_per_sec: number
        }
        Returns: boolean
      }
      get_link_invitation: {
        Args: { _token_hash: string }
        Returns: {
          already_member: boolean
          company_name: string
          expired: boolean
          role: Database["public"]["Enums"]["app_role"]
          status: string
        }[]
      }
      has_company_role: {
        Args: {
          _company_id: string
          _roles: Database["public"]["Enums"]["app_role"][]
          _user_id: string
        }
        Returns: boolean
      }
      is_company_member: {
        Args: { _company_id: string; _user_id: string }
        Returns: boolean
      }
    }
    Enums: {
      account_class:
        | "revenue"
        | "deduction"
        | "cogs"
        | "selling_expense"
        | "admin_expense"
        | "other_operating_expense"
        | "depreciation"
        | "financial_result"
        | "tax_on_profit"
        | "non_operating"
        | "balance_sheet"
      app_role: "owner" | "admin" | "member"
      category_kind: "revenue" | "expense"
      dre_group:
        | "revenue"
        | "cmv"
        | "supplier"
        | "freight"
        | "fixed"
        | "variable"
        | "operational"
        | "other"
      dre_line:
        | "receita_bruta"
        | "deducoes"
        | "receita_liquida"
        | "cmv"
        | "lucro_bruto"
        | "despesa_comercial"
        | "despesa_administrativa"
        | "despesa_operacional"
        | "ebitda"
        | "depreciacao"
        | "ebit"
        | "resultado_financeiro"
        | "lair"
        | "ir_csll"
        | "lucro_liquido"
        | "nao_aplicavel"
      goal_kind: "revenue" | "profit" | "expense_cap"
      party_kind: "client" | "supplier" | "both"
      payment_method: "cash" | "pix" | "boleto" | "cheque" | "card"
      tx_kind: "revenue" | "expense"
      tx_status: "pending" | "paid"
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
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
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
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
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never) = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never) = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {
      account_class: [
        "revenue",
        "deduction",
        "cogs",
        "selling_expense",
        "admin_expense",
        "other_operating_expense",
        "depreciation",
        "financial_result",
        "tax_on_profit",
        "non_operating",
        "balance_sheet",
      ],
      app_role: ["owner", "admin", "member"],
      category_kind: ["revenue", "expense"],
      dre_group: [
        "revenue",
        "cmv",
        "supplier",
        "freight",
        "fixed",
        "variable",
        "operational",
        "other",
      ],
      dre_line: [
        "receita_bruta",
        "deducoes",
        "receita_liquida",
        "cmv",
        "lucro_bruto",
        "despesa_comercial",
        "despesa_administrativa",
        "despesa_operacional",
        "ebitda",
        "depreciacao",
        "ebit",
        "resultado_financeiro",
        "lair",
        "ir_csll",
        "lucro_liquido",
        "nao_aplicavel",
      ],
      goal_kind: ["revenue", "profit", "expense_cap"],
      party_kind: ["client", "supplier", "both"],
      payment_method: ["cash", "pix", "boleto", "cheque", "card"],
      tx_kind: ["revenue", "expense"],
      tx_status: ["pending", "paid"],
    },
  },
} as const

