import dotenv from 'dotenv';
import { createClient } from '@supabase/supabase-js';

dotenv.config();
const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

(async () => {
  const { data, error } = await supabase.from('patients').select('*').limit(20).order('created_at', { ascending: false });
  if (error) {
    console.error('patients error', error);
    return;
  }
  console.log('patients:', data);
})();