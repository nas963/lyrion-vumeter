package Plugins::VUMeter::Settings;

# Podesavanja: izgled VU metra posebno za Material i za TV (kazaljke, trake, iskljuceno), referentni nivo,
# kasnjenje prikaza, snimanje talasa strimova; stanje servisa vumeterd.

use strict;
use warnings;
use utf8;
use base qw(Slim::Web::Settings);

use JSON::PP ();

use Slim::Networking::SimpleSyncHTTP;
use Slim::Utils::Prefs;

my $prefs = preferences('plugin.vumeter');

sub name { return Slim::Web::HTTP::CSRF->protectName('PLUGIN_VUMETER') }

sub page { return Slim::Web::HTTP::CSRF->protectURI('plugins/VUMeter/settings/basic.html') }

sub prefs { return ($prefs, qw(material tv ref materialDelay tvDelay port record)) }

sub handler {
	my ($class, $client, $params, @rest) = @_;

	if ($params->{saveSettings}) {
		$params->{pref_record} = $params->{pref_record} ? 1 : 0;
		for my $k (qw(material tv)) {
			my $v = $params->{"pref_$k"} // '';
			$params->{"pref_$k"} = $Plugins::VUMeter::Plugin::DEFAULTS{$k} unless grep { $_ eq $v } @Plugins::VUMeter::Plugin::STYLES;
		}
		for my $k (qw(materialDelay tvDelay port)) {
			my $v = $params->{"pref_$k"} // '';
			$params->{"pref_$k"} = $Plugins::VUMeter::Plugin::DEFAULTS{$k} unless $v =~ /^-?\d+\z/;
		}
		my $ref = $params->{pref_ref} // '';
		$params->{pref_ref} = 'auto' unless $ref =~ /^-\d+\z/ && $ref >= -30 && $ref <= -3;
		for my $k (qw(materialDelay tvDelay)) {
			$params->{"pref_$k"} = 0 if $params->{"pref_$k"} < 0;
			$params->{"pref_$k"} = 2000 if $params->{"pref_$k"} > 2000;
		}
	}

	$params->{vuStyles} = \@Plugins::VUMeter::Plugin::STYLES;
	$params->{vuRefs} = [ 'auto', map { -$_ } 6 .. 24 ];
	$params->{vuPlayers} = _players(Plugins::VUMeter::Plugin::config()->{port});

	return $class->SUPER::handler($client, $params, @rest);
}

# plejeri koje servis vidi (squeezelite sa -v na ovom racunaru), ili undef ako servis ne odgovara
sub _players {
	my ($port) = @_;
	my $http = Slim::Networking::SimpleSyncHTTP->new({ timeout => 2 });
	my $res = eval { $http->get("http://127.0.0.1:$port/players") };
	return undef unless $res && $res->is_success;
	my $list = eval { JSON::PP->new->decode($res->content) };
	return undef unless ref $list eq 'ARRAY';
	for my $p (@$list) {
		my $c = Slim::Player::Client::getClient($p->{id} // '');
		$p->{name} = $c ? $c->name : $p->{id};
	}
	return $list;
}

1;
