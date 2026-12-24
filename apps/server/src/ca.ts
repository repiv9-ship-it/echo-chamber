/** CA certificate embedded into device configs for the external broker (MQTT_MODE=hivemq). */
import { readFileSync } from 'node:fs';
import { rootCertificates, } from 'node:tls';
import { X509Certificate } from 'node:crypto';
import { config } from './config.ts';

let cached: string | null | undefined;

/**
 * MQTT_EXTERNAL_CA_FILE if set; otherwise, for broker.hivemq.com, Amazon Root CA 1 (its certificate chain,
 * checked 2026-12: mqttdashboard.com <- Amazon RSA 2048 M04 <- Amazon Root CA 1), taken from Node's own CA store.
 */
export function externalCaCert(): string | null {
  if (cached !== undefined) return cached;
  const file = process.env.MQTT_EXTERNAL_CA_FILE?.trim();
  if (file) return (cached = readFileSync(file, 'utf8'));
  if (config.mqtt.external.host === 'broker.hivemq.com') {
    cached = rootCertificates.find(pem => new X509Certificate(pem).subject.split('\n').includes('CN=Amazon Root CA 1')) ?? null;
  } else cached = null;
  return cached;
}
