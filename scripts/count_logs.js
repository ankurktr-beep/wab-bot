import dotenv from 'dotenv';
import { createClient } from '@supabase/supabase-js';

dotenv.config();
const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

(async () => {
  const { data, error } = await supabase.rpc('count_rows', { table_name: 'conversation_logs' }).catch(e => ({ error: e }));
  console.log({ data, error });
})();