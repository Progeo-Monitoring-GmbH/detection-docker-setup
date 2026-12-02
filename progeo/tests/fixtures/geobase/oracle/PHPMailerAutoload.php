<?php
// Stand-in for the PHPMailer the GeobaseWEB scripts require_once: records
// what they would send (no SMTP, never the password) as one JSON line per
// send() in /oracle/mails.jsonl. Only for record.sh.

class PHPMailer {
    public $SMTPDebug = 0;
    public $SingleTo = false;
    public $Debugoutput = '';
    public $Host = '';
    public $Port = 0;
    public $SMTPAuth = false;
    public $Username = '';
    public $Password = '';
    public $Subject = '';
    public $Body = '';
    public $ErrorInfo = '';
    private $calls = array();

    private function call($name, $args) {
        $this->calls[] = array($name, $args);
        return true;
    }
    public function isSMTP() { return $this->call('isSMTP', array()); }
    public function setFrom($address, $name = '') { return $this->call('setFrom', array($address, $name)); }
    public function addReplyTo($address, $name = '') { return $this->call('addReplyTo', array($address, $name)); }
    public function addAddress($address, $name = '') { return $this->call('addAddress', array($address, $name)); }
    public function addBCC($address, $name = '') { return $this->call('addBCC', array($address, $name)); }
    public function addCustomHeader($name, $value = null) { return $this->call('addCustomHeader', array($name, $value)); }
    public function AddAttachment($path, $name = '') {
        return $this->call('AddAttachment', array($path, $name, is_file((string) $path)));
    }
    public function msgHTML($html) { $this->Body = $html; return $this->call('msgHTML', array()); }
    public function send() {
        $record = array(
            'subject' => $this->Subject,
            'body' => $this->Body,
            'calls' => $this->calls,
        );
        file_put_contents('/oracle/mails.jsonl', json_encode($record) . "\n", FILE_APPEND);
        return true;
    }
}
