import dotenv from 'dotenv';
import { createClient } from '@supabase/supabase-js';

dotenv.config();
const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

(async () => {
  try {
    const now = new Date().toISOString();
    const insert = await supabase.from('conversation_logs').insert({
      patient_phone: '+11111111111',
      direction: 'test',
      message_text: 'test log ' + now,
      intent: 'test_intent',
      language: 'en',
      timestamp: now
    }).select();

    console.log('insert result:', insert.error || insert.data);

    const { data, error } = await supabase.from('conversation_logs').select('*').eq('patient_phone', '+11111111111').order('timestamp', { ascending: false }).limit(5);
    console.log('fetch result:', error || data);
  } catch (err) {
    console.error(err);
  }
})();