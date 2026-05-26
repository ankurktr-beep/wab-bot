import dotenv from 'dotenv';
import { createClient } from '@supabase/supabase-js';

dotenv.config();
const supabaseUrl = process.env.SUPABASE_URL;
const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const supabase = createClient(supabaseUrl, supabaseKey);

(async () => {
  try {
    const { data, error } = await supabase
      .from('conversation_logs')
      .select('*')
      .order('timestamp', { ascending: false })
      .limit(20);

    if (error) {
      console.error('Supabase error', error);
      process.exit(1);
    }

    console.log('Recent conversation_logs:');
    for (const row of data) {
      console.log(`${row.timestamp} | ${row.patient_phone} | ${row.direction || 'inbound'} | ${row.message_text}`);
    }
  } catch (err) {
    console.error(err);
  }
})();
