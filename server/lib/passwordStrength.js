// Verificação de senhas fracas (sem dependências): sequências, repetições, senhas comuns e dados pessoais.
const COMMON = ['1234567890', '0123456789', '12345678910', 'qwertyuiop', 'asdfghjkl', 'senha12345', 'senhasenha', 'password12', 'abc1234567',
  'mudar12345', 'brasil1234', 'terapia123', '1q2w3e4r5t', 'qwerty1234', 'iloveyou12', 'aaaaaaaaaa', 'admin12345', '11223344556677'];
const SEQS = ['0123456789', '9876543210', 'abcdefghijklmnopqrstuvwxyz', 'qwertyuiop', 'asdfghjkl', 'zxcvbnm'];

export function weakPasswordReason(pw, { email = '', name = '' } = {}) {
  const p = String(pw || '');
  const low = p.toLowerCase();
  if (p.length < 10) return 'A senha deve ter pelo menos 10 caracteres.';
  if (/^(.)\1+$/.test(p) || new Set(low).size <= 3) return 'A senha repete poucos caracteres. Use uma combinação mais variada.';
  if (/^\d+$/.test(p)) return 'A senha não pode ter apenas números.';
  if (COMMON.includes(low)) return 'Essa senha é muito comum. Escolha outra.';
  if (SEQS.some((s) => s.includes(low))) return 'A senha não pode ser uma sequência do teclado ou do alfabeto.';
  const user = email.split('@')[0].toLowerCase();
  if (user.length >= 4 && low.includes(user)) return 'A senha não pode conter o seu e-mail.';
  for (const part of name.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').split(/\s+/).filter((w) => w.length >= 4)) {
    if (low.normalize('NFD').replace(/[\u0300-\u036f]/g, '').includes(part) && p.length < 16) return 'A senha não pode ser baseada no seu nome.';
  }
  return null;
}
