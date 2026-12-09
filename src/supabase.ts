import { createClient } from '@supabase/supabase-js'
// Publiczny klucz (publishable) — może być w kodzie strony. Nigdy nie wklejaj tu klucza secret/service_role.
export const sb = createClient('https://fpkhwkdtekyyfpbblydq.supabase.co', 'sb_publishable_j-p7Xdhi2mvYGu5AaQFQ0g_GiOrp_hQ')
