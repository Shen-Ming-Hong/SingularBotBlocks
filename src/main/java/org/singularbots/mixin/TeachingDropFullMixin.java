package org.singularbots.mixin;

import dan200.computercraft.api.turtle.*;
import dan200.computercraft.shared.turtle.core.*;
import org.spongepowered.asm.mixin.*;
import org.spongepowered.asm.mixin.injection.*;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfoReturnable;

/**
 * CC: Tweaked reports a full robot inventory (suck) and a full container in front (drop) with the same
 * "No space for items". Students read both as "my robot is full", so a drop names the full container instead.
 */
@Mixin(value=TurtleDropCommand.class,remap=false)
public abstract class TeachingDropFullMixin {
    @Shadow(remap=false) @Final private InteractDirection direction;
    @Inject(method="execute",at=@At("RETURN"),cancellable=true)
    private void eduContainerFull(ITurtleAccess turtle,CallbackInfoReturnable<TurtleCommandResult> result){
        var value=result.getReturnValue();
        if(value!=null&&!value.isSuccess()&&"No space for items".equals(value.getErrorMessage()))
            result.setReturnValue(TurtleCommandResult.failure(org.singularbots.turtle.RemoteDiagnostics.containerFull(direction.name())));
    }
}
