<?php
// Plays cases.json against the original GeobaseWEB scripts (PHP's built-in
// server, started by record.sh) and records per case: status, body, the
// files that appeared/changed/vanished, the mails (PHPMailer stub and
// mail()) and PHP's warnings. Output: geobase_oracle.json. Only for record.sh.

$cases = json_decode(file_get_contents($argv[1]), true);
$out = $argv[2];
$root = '/mnt/rid/97/91/51359791/htdocs/Data/progeo';
$base = 'http://127.0.0.1:8080/GeobaseWEB/';
$scripts = json_decode(file_get_contents('/oracle/scripts.json'), true);

function snapshot($root, $scripts) {
    $files = array();
    $it = new RecursiveIteratorIterator(new RecursiveDirectoryIterator($root, FilesystemIterator::SKIP_DOTS));
    foreach ($it as $file) {
        $rel = substr($file->getPathname(), strlen($root) + 1);
        if (in_array($rel, $scripts)) {
            continue;
        }
        $data = file_get_contents($file->getPathname());
        $entry = array('sha256' => hash('sha256', $data), 'size' => strlen($data));
        if (strlen($data) <= 8192 && mb_check_encoding($data, 'UTF-8')) {
            $entry['text'] = $data;
        }
        $files[$rel] = $entry;
    }
    ksort($files);
    return $files;
}

function tail_from($path, &$offset) {
    if (!is_file($path)) {
        return '';
    }
    $data = file_get_contents($path);
    $new = substr($data, $offset);
    $offset = strlen($data);
    return $new === false ? '' : $new;
}

$results = array();
$mailOffset = 0;
$sendmailOffset = 0;
$errorOffset = 0;
foreach ($cases as $case) {
    $before = snapshot($root, $scripts);
    $url = $base . $case['site'] . '/' . $case['path'];
    if (!empty($case['query'])) {
        $url .= '?' . $case['query'];
    }
    $ch = curl_init($url);
    $headers = array();
    foreach (($case['headers'] ?? array()) as $name => $value) {
        $headers[] = "$name: $value";
    }
    if ($case['method'] === 'POST') {
        $fields = $case['form'] ?? array();
        $tmp = null;
        if (!empty($case['file'])) {
            $f = $case['file'];
            if (isset($f['fill'])) {
                $content = str_repeat($f['fill'], $f['size']);
            } elseif (isset($f['b64'])) {
                $content = base64_decode($f['b64']);
            } else {
                $content = $f['text'];
            }
            $tmp = tempnam('/tmp', 'case');
            file_put_contents($tmp, $content);
            $fields[$f['field'] ?? 'file'] = new CURLFile($tmp, $f['type'], $f['name']);
        }
        curl_setopt($ch, CURLOPT_POST, 1);
        // An empty array still sends a multipart body, like a form without fields.
        curl_setopt($ch, CURLOPT_POSTFIELDS, $fields);
    }
    curl_setopt($ch, CURLOPT_HTTPHEADER, $headers);
    curl_setopt($ch, CURLOPT_RETURNTRANSFER, 1);
    $t0 = time();
    $body = curl_exec($ch);
    $t1 = time();
    $status = curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
    $contentType = curl_getinfo($ch, CURLINFO_CONTENT_TYPE);
    curl_close($ch);
    if (!empty($tmp)) {
        unlink($tmp);
    }
    usleep(200000);  // the server writes its error log after answering
    $after = snapshot($root, $scripts);

    $changed = array();
    foreach ($after as $rel => $entry) {
        if (!isset($before[$rel]) || $before[$rel]['sha256'] !== $entry['sha256']) {
            $changed[$rel] = $entry;
        }
    }
    $removed = array_values(array_diff(array_keys($before), array_keys($after)));

    $mails = array();
    foreach (explode("\n", trim(tail_from('/oracle/mails.jsonl', $mailOffset))) as $line) {
        if ($line !== '') {
            $mails[] = json_decode($line, true);
        }
    }
    $results[] = array(
        'case' => $case,
        'time' => array($t0, $t1),
        'status' => $status,
        'content_type' => $contentType,
        'body' => $body,
        'changed' => (object) $changed,
        'removed' => $removed,
        'mails' => $mails,
        'sendmail' => tail_from('/oracle/sendmail.log', $sendmailOffset),
        'php_errors' => tail_from('/oracle/php_errors.log', $errorOffset),
    );
}

file_put_contents($out, json_encode(array(
    'php_version' => PHP_VERSION,
    'timezone' => date_default_timezone_get(),
    'results' => $results,
), JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE) . "\n");
echo count($results) . " cases recorded\n";
