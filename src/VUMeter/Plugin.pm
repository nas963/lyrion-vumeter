package Plugins::VUMeter::Plugin;

# VU meter for players running on the server itself (squeezelite): levels of what is playing right now, for every
# source (CD, library, Qobuz, TIDAL, radio). Levels come from the vumeterd service (system/, built into
# Audio$OS), which reads the shared memory of squeezelite started with -v; the audio is not touched.
#
# Display: Material Skin (HTML/EN/plugins/VUMeter/material/vumeter-material.js, loaded by a block in
# <prefs>/material-skin/custom.js) and TV via the Cast Now Playing plugin. The look is chosen separately for each:
# analog needles or bars (LED), or off.
#
# Along the way the service records the waveform of tracks from streams (Qobuz, TIDAL...) while a track plays in full, and writes it
# to the Waveform plugin (waveform put), so next time it is there right away.
#
# CLI (JSON-RPC):
#   vumeter config   -> material, tv (needles|bars|scope|spectrum|off), ref (auto or dBFS for 0 VU), materialDelay, tvDelay (ms),
#                       port (of the service), record (1 = record stream waveforms)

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
	# 0.1.0 had a fixed -14 dBFS: on loud recordings the needle sat past +3 all the time; switch to auto
	$prefs->migrate(1, sub { $prefs->set('ref', 'auto') if ($prefs->get('ref') // '') eq '-14'; 1 });
	$class->SUPER::initPlugin(@_);

	if (main::WEBUI) {
		require Plugins::VUMeter::Settings;
		Plugins::VUMeter::Settings->new;
	}

	Slim::Control::Request::addDispatch([ 'vumeter', 'config' ], [ 0, 1, 0, \&_cli_config ]);
	return;
}

# the meter on Material's Now Playing page
sub postinitPlugin {
	my $mdir = File::Spec->catdir(Slim::Utils::Prefs::dir(), 'material-skin');
	eval { Plugins::VUMeter::MaterialBridge::load($mdir, version()); 1 } or $log->error("Material Skin script not set up: $@");
	return;
}

sub getDisplayName { 'PLUGIN_VUMETER' }

# version from install.xml (0.0.0 in the dev copy)
sub version {
	my $d = eval { Slim::Utils::PluginManager->dataForPlugin(__PACKAGE__) } || {};
	return $d->{version} // '';
}

# config() -> settings (validated), for the CLI and for the Cast plugin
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
