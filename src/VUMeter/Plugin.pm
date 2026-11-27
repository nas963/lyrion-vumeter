package Plugins::VUMeter::Plugin;

# VU metar za plejere koji rade na samom serveru (squeezelite): nivoi zvuka koji upravo svira, za svaki
# izvor (CD, biblioteka, Qobuz, TIDAL, radio). Nivoe daje servis vumeterd (system/, na Audio$OS-u je
# ugradjen), koji cita deljenu memoriju squeezelite-a pokrenutog sa -v; zvuk se ne dira.
#
# Prikaz: Material Skin (HTML/EN/plugins/VUMeter/material/vumeter-material.js, ucitava ga blok u
# <prefs>/material-skin/custom.js) i TV preko plugina Cast Now Playing. Za svaki se posebno bira izgled:
# analogne kazaljke ili trake (LED), ili iskljuceno.
#
# Servis usput snima talasni oblik pesama sa strimova (Qobuz, TIDAL...) dok pesma svira cela, i upisuje ga
# u plugin Waveform (waveform put), pa je sledeci put odmah tu.
#
# CLI (JSON-RPC):
#   vumeter config   -> material, tv (needles|bars|scope|spectrum|off), ref (auto ili dBFS za 0 VU), materialDelay, tvDelay (ms),
#                       port (servisa), record (1 = snimaj talase strimova)

use strict;
use warnings;
use utf8;
use base qw(Slim::Plugin::Base);

use File::Spec ();

use Slim::Control::Request;
use Slim::Utils::Log;
use Slim::Utils::Prefs;

use Plugins::VUMeter::MaterialBridge;

my $log = Slim::Utils::Log->addLogCategory({
	category     => 'plugin.vumeter',
	defaultLevel => 'WARN',
	description  => 'PLUGIN_VUMETER',
});

my $prefs = preferences('plugin.vumeter');

our %DEFAULTS = (
	material      => 'needles',
	tv            => 'needles',
	ref           => 'auto',
	materialDelay => 60,
	tvDelay       => 0,
	port          => 9095,
	record        => 1,
);
our @STYLES = qw(needles bars scope spectrum off);

sub initPlugin {
	my $class = shift;
	$prefs->init({ %DEFAULTS });
	# 0.1.0 je imao fiksnih -14 dBFS: kazaljka je na glasnim snimcima stalno iza +3; prelazak na auto
	$prefs->migrate(1, sub { $prefs->set('ref', 'auto') if ($prefs->get('ref') // '') eq '-14'; 1 });
	$class->SUPER::initPlugin(@_);

	if (main::WEBUI) {
		require Plugins::VUMeter::Settings;
		Plugins::VUMeter::Settings->new;
	}

	Slim::Control::Request::addDispatch([ 'vumeter', 'config' ], [ 0, 1, 0, \&_cli_config ]);

	my $mdir = File::Spec->catdir(Slim::Utils::Prefs::dir(), 'material-skin');
	eval { Plugins::VUMeter::MaterialBridge::install($mdir, version()); 1 } or $log->error("Material Skin blok nije postavljen: $@");
}

sub getDisplayName { 'PLUGIN_VUMETER' }

# verzija iz install.xml (u razvojnoj kopiji 0.0.0)
sub version {
	my $d = eval { Slim::Utils::PluginManager->dataForPlugin(__PACKAGE__) } || {};
	return $d->{version} // '';
}

# config() -> podesavanja (proverena), za CLI i za Cast plugin
sub config {
	my %c;
	for my $k (keys %DEFAULTS) {
		my $v = $prefs->get($k);
		$c{$k} = defined $v ? $v : $DEFAULTS{$k};
	}
	for my $k (qw(material tv)) {
		$c{$k} = $DEFAULTS{$k} unless grep { $_ eq $c{$k} } @STYLES;
	}
	$c{ref} = $DEFAULTS{ref} unless $c{ref} eq 'auto' || $c{ref} =~ /^-\d+\z/;
	$c{ref} += 0 unless $c{ref} eq 'auto';
	for my $k (qw(materialDelay tvDelay port)) {
		$c{$k} = $DEFAULTS{$k} unless $c{$k} =~ /^-?\d+\z/;
		$c{$k} += 0;
	}
	$c{record} = $c{record} ? 1 : 0;
	return \%c;
}

sub _cli_config {
	my ($request) = @_;
	my $c = config();
	$request->addResult($_ => $c->{$_}) for sort keys %$c;
	$request->setStatusDone;
}

1;
