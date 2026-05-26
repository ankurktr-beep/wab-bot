import dotenv from 'dotenv';
import { createClient } from '@supabase/supabase-js';

dotenv.config();
const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

(async () => {
  const { data, count, error } = await supabase.from('conversation_logs').select('*', { count: 'exact' }).limit(1);
  if (error) console.error('count error', error);
  else console.log('count:', count);
})();