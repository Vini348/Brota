import nodemailer from 'nodemailer';
import { cfg } from './config.js';

const tx = cfg.mailJson ? nodemailer.createTransport({ jsonTransport: true })
  : cfg.smtp ? nodemailer.createTransport(cfg.smtp) : null;
// Em produção a recuperação de senha só existe com SMTP; em desenvolvimento o link vai para o console.
export const resetEnabled = !!tx || !cfg.prod;
export let lastMail = null; // usado só nos testes (transporte "json")

export async function sendMail(to, subject, text) {
  if (!tx) { if (!cfg.prod) console.log(`\n[e-mail de desenvolvimento] Para: ${to}\n${subject}\n${text}\n`); return; }
  const info = await tx.sendMail({ from: cfg.mailFrom, to, subject, text });
  if (cfg.mailJson) lastMail = JSON.parse(info.message);
}
